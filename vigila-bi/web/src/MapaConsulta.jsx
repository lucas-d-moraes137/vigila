import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { supabase } from './supabaseClient';

const CENTRO_RECIFE = [-8.06, -34.875];
const OSRM_BASES = [
  'https://routing.openstreetmap.de/routed-foot/route/v1/foot',
  'https://router.project-osrm.org/route/v1/foot',
];

function faixaPorHora(horaStr) {
  const [h, m] = (horaStr || '12:00').split(':').map(Number);
  const mins = (h || 0) * 60 + (m || 0);
  if (mins >= 330 && mins < 720) return 'manha';
  if (mins >= 720 && mins < 1050) return 'tarde';
  if (mins >= 1050) return 'noite';
  return 'madrugada';
}

function normalizarParLatLng(par) {
  if (!Array.isArray(par) || par.length < 2) return null;
  const a = Number(par[0]);
  const b = Number(par[1]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (Math.abs(a) > 20 && Math.abs(b) < 20) return [b, a];
  return [b, a];
}

function coordsVia(via) {
  if (!via?.coordenadas_geojson) return [];
  let geo = via.coordenadas_geojson;
  if (typeof geo === 'string') {
    try {
      geo = JSON.parse(geo);
    } catch {
      return [];
    }
  }
  if (!geo?.coordinates) return [];

  if (geo.type === 'LineString') {
    return geo.coordinates.map(normalizarParLatLng).filter(Boolean);
  }
  if (geo.type === 'MultiLineString') {
    return geo.coordinates.flat().map(normalizarParLatLng).filter(Boolean);
  }
  if (geo.type === 'Polygon') {
    return (geo.coordinates[0] || []).map(normalizarParLatLng).filter(Boolean);
  }
  return [];
}

function distanciaMetros(a, b) {
  const R = 6371000;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b[0] - a[0]);
  const dLng = rad(b[1] - a[1]);
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x)));
}

function distanciaSegmentoZonaMetros(p1, p2, zona) {
  const latScale = 111320;
  const lngScale = 111320 * Math.cos((zona.lat * Math.PI) / 180);

  const ax = (p1[1] - zona.lng) * lngScale;
  const ay = (p1[0] - zona.lat) * latScale;
  const bx = (p2[1] - zona.lng) * lngScale;
  const by = (p2[0] - zona.lat) * latScale;

  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (-ax * dx - ay * dy) / len2));
  const px = ax + t * dx;
  const py = ay + t * dy;
  return Math.hypot(px, py);
}

function avaliarRota(route, zonas) {
  const coords = route.geometry?.coordinates || [];
  const latlngs = coords.map(([lng, lat]) => [lat, lng]);
  let colisoes = 0;
  const zonasAtingidas = [];

  for (const z of zonas) {
    let atingiu = false;
    for (let i = 0; i < latlngs.length - 1; i++) {
      if (distanciaSegmentoZonaMetros(latlngs[i], latlngs[i + 1], z) <= z.raio + 30) {
        colisoes += 1;
        atingiu = true;
      }
    }
    if (atingiu) zonasAtingidas.push(z);
  }

  return {
    latlngs,
    distanciaM: Math.round(route.distance || 0),
    duracaoMin: Math.max(1, Math.round((route.duration || 0) / 60)),
    colisoes,
    zonasAtingidas,
  };
}

async function buscarRotasOsrm(pontosLatLng) {
  const coordsStr = pontosLatLng.map(([lat, lng]) => `${lng},${lat}`).join(';');
  for (const base of OSRM_BASES) {
    try {
      const url = `${base}/${coordsStr}?alternatives=true&overview=full&geometries=geojson`;
      const resp = await fetch(url);
      if (!resp.ok) continue;
      const json = await resp.json();
      if (json.routes?.length) return json.routes;
    } catch {
      // tenta próximo endpoint
    }
  }
  return [];
}

function gerarWaypointsDesvio(origem, destino, zona) {
  const latScale = 111320;
  const lngScale = 111320 * Math.cos((zona.lat * Math.PI) / 180);

  let vx = (destino[1] - origem[1]) * lngScale;
  let vy = (destino[0] - origem[0]) * latScale;
  const len = Math.hypot(vx, vy) || 1;
  vx /= len;
  vy /= len;

  const nx = -vy;
  const ny = vx;
  const d1 = zona.raio + 220;
  const d2 = zona.raio + 420;

  return [
    [zona.lat + (ny * d1) / latScale, zona.lng + (nx * d1) / lngScale],
    [zona.lat - (ny * d1) / latScale, zona.lng - (nx * d1) / lngScale],
    [zona.lat + (ny * d2) / latScale, zona.lng + (nx * d2) / lngScale],
    [zona.lat - (ny * d2) / latScale, zona.lng - (nx * d2) / lngScale],
    [zona.lat + d1 / latScale, zona.lng],
    [zona.lat - d1 / latScale, zona.lng],
    [zona.lat, zona.lng + d1 / lngScale],
    [zona.lat, zona.lng - d1 / lngScale],
  ];
}

export default function MapaConsulta({ alertas = [], vias = [], panicos = [], onReload }) {
  const mapElRef = useRef(null);
  const mapRef = useRef(null);
  const layersRef = useRef(null);

  const [apoios, setApoios] = useState([]);
  const [riscosHorario, setRiscosHorario] = useState({});
  const [hora, setHora] = useState(() => {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  });

  const [mostrarZonas, setMostrarZonas] = useState(true);
  const [mostrarVias, setMostrarVias] = useState(false);
  const [mostrarAlertas, setMostrarAlertas] = useState(true);
  const [mostrarApoios, setMostrarApoios] = useState(true);
  const [ignorarExpiracao, setIgnorarExpiracao] = useState(true);
  const [filtroTipo, setFiltroTipo] = useState('todos');
  const [minConfirmacoes, setMinConfirmacoes] = useState(1);

  const [modoClique, setModoClique] = useState('rota');
  const [origem, setOrigem] = useState(null);
  const [destino, setDestino] = useState(null);
  const [pontoAlerta, setPontoAlerta] = useState(null);
  const [tipoNovoAlerta, setTipoNovoAlerta] = useState('assalto_risco');
  const [rotaInfo, setRotaInfo] = useState(null);
  const [calculando, setCalculando] = useState(false);
  const [msg, setMsg] = useState('');
  const [erro, setErro] = useState('');

  const faixa = faixaPorHora(hora);

  const mapaVias = useMemo(() => {
    const m = {};
    vias.forEach((v) => {
      m[v.id] = v;
    });
    return m;
  }, [vias]);

  const tiposUnicos = useMemo(() => {
    const s = new Set(alertas.map((a) => a.tipo).filter(Boolean));
    return ['todos', ...Array.from(s)];
  }, [alertas]);

  const alertasFiltrados = useMemo(() => {
    const agoraMs = Date.now();
    return alertas.filter((a) => {
      const expiraMs = a.expira_em ? Date.parse(a.expira_em) : NaN;
      const valido = ignorarExpiracao || !Number.isFinite(expiraMs) || expiraMs > agoraMs;
      const okTipo = filtroTipo === 'todos' || a.tipo === filtroTipo;
      const okConf = (a.confirmacoes || 1) >= Number(minConfirmacoes);
      const lat = Number(a.latitude);
      const lng = Number(a.longitude);
      return valido && okTipo && okConf && Number.isFinite(lat) && Number.isFinite(lng);
    });
  }, [alertas, filtroTipo, minConfirmacoes, ignorarExpiracao]);

  const regioesEvitar = useMemo(() => {
    const zonas = [];

    alertasFiltrados.forEach((a) => {
      const raio =
        a.tipo === 'assalto_ocorrido' || a.tipo === 'assalto_risco'
          ? 220
          : (a.confirmacoes || 1) >= 2
            ? 180
            : 150;
      zonas.push({
        id: `alerta-${a.id}`,
        titulo: (a.tipo || 'alerta').replace(/_/g, ' '),
        subtitulo: `${a.confirmacoes || 1} confirmação(ões) • ${mapaVias[a.segmento_id]?.bairro || 'Recife'}`,
        lat: Number(a.latitude),
        lng: Number(a.longitude),
        raio,
      });
    });

    if (zonas.length === 0) {
      panicos
        .filter((p) => p.latitude != null && p.longitude != null)
        .forEach((p) => {
          zonas.push({
            id: `panico-${p.id}`,
            titulo: `Pânico #${p.id}`,
            subtitulo: `Status: ${p.status || 'ativo'}`,
            lat: Number(p.latitude),
            lng: Number(p.longitude),
            raio: 200,
          });
        });
    }

    return zonas;
  }, [alertasFiltrados, mapaVias, panicos]);

  const viasComRisco = useMemo(() => {
    return vias
      .map((v) => ({
        ...v,
        scoreEfetivo: riscosHorario[v.id] ?? v.score_risco ?? null,
      }))
      .sort((a, b) => (b.scoreEfetivo ?? -1) - (a.scoreEfetivo ?? -1));
  }, [vias, riscosHorario]);

  useEffect(() => {
    let ativo = true;
    async function buscarExtras() {
      try {
        const [resApoios, resRisco] = await Promise.all([
          supabase.from('pontos_apoio').select('*'),
          supabase.from('score_risco_horario').select('*').eq('faixa_horaria', faixa),
        ]);
        if (!ativo) return;

        if (!resApoios.error) setApoios(resApoios.data || []);
        if (!resRisco.error) {
          const map = {};
          (resRisco.data || []).forEach((r) => {
            map[r.segmento_id] = r.score_risco;
          });
          setRiscosHorario(map);
        }
      } catch {
        // ignora tabelas opcionais ausentes
      }
    }
    buscarExtras();
    return () => {
      ativo = false;
    };
  }, [faixa]);

  useEffect(() => {
    if (!mapElRef.current || mapRef.current) return;

    const map = L.map(mapElRef.current).setView(CENTRO_RECIFE, 14);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    map.createPane('zonasPane');
    map.getPane('zonasPane').style.zIndex = 410;

    const layers = {
      zonas: L.layerGroup().addTo(map),
      vias: L.layerGroup().addTo(map),
      alertas: L.layerGroup().addTo(map),
      apoios: L.layerGroup().addTo(map),
      panicos: L.layerGroup().addTo(map),
      rota: L.layerGroup().addTo(map),
      marcadores: L.layerGroup().addTo(map),
    };

    mapRef.current = map;
    layersRef.current = layers;

    const timer = setTimeout(() => map.invalidateSize(), 150);
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(mapElRef.current);

    return () => {
      clearTimeout(timer);
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      layersRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const onClick = (e) => {
      const p = [e.latlng.lat, e.latlng.lng];
      setErro('');
      setMsg('');

      if (modoClique === 'alerta') {
        setPontoAlerta(p);
        setMsg(`Ponto de alerta marcado: ${p[0].toFixed(5)}, ${p[1].toFixed(5)}`);
        return;
      }

      if (!origem || (origem && destino)) {
        setOrigem(p);
        setDestino(null);
        setRotaInfo(null);
        layersRef.current?.rota.clearLayers();
        setMsg('Origem marcada. Clique em outro ponto para o destino.');
      } else {
        setDestino(p);
        setMsg('Destino marcado. Clique em "Calcular rota segura".');
      }
    };

    map.on('click', onClick);
    return () => map.off('click', onClick);
  }, [modoClique, origem, destino]);

  useEffect(() => {
    const layers = layersRef.current;
    if (!layers) return;

    layers.zonas.clearLayers();
    layers.vias.clearLayers();
    layers.alertas.clearLayers();
    layers.apoios.clearLayers();
    layers.panicos.clearLayers();
    layers.marcadores.clearLayers();

    if (mostrarZonas) {
      regioesEvitar.forEach((z) => {
        L.circle([z.lat, z.lng], {
          pane: 'zonasPane',
          radius: z.raio,
          color: '#dc2626',
          weight: 3,
          fillColor: '#ef4444',
          fillOpacity: 0.28,
        })
          .bindPopup(`<b>Evitar: ${z.titulo}</b><br/>${z.subtitulo}`)
          .addTo(layers.zonas);
      });
    }

    if (mostrarAlertas) {
      alertasFiltrados.forEach((a) => {
        L.circleMarker([Number(a.latitude), Number(a.longitude)], {
          radius: 7,
          color: '#f2b84b',
          fillColor: '#e5484d',
          fillOpacity: 0.9,
        })
          .bindPopup(`<b>${(a.tipo || 'alerta').replace(/_/g, ' ')}</b><br/>Confirmações: ${a.confirmacoes || 1}`)
          .addTo(layers.alertas);
      });
    }

    if (mostrarApoios) {
      apoios.forEach((ap) => {
        if (ap.latitude == null || ap.longitude == null) return;
        L.circleMarker([Number(ap.latitude), Number(ap.longitude)], {
          radius: 7,
          color: '#4cc38a',
          fillOpacity: 0.85,
        })
          .bindPopup(`<b>${ap.nome}</b><br/>${ap.tipo || 'Ponto de apoio'}`)
          .addTo(layers.apoios);
      });
    }

    panicos
      .filter((p) => p.status === 'ativo' && p.latitude != null && p.longitude != null)
      .forEach((p) => {
        L.circleMarker([Number(p.latitude), Number(p.longitude)], {
          radius: 10,
          color: '#fff',
          fillColor: '#dc2626',
          fillOpacity: 0.95,
        })
          .bindPopup(`<b>Pânico ativo #${p.id}</b>`)
          .addTo(layers.panicos);
      });

    if (origem) {
      L.circleMarker(origem, { radius: 8, color: '#16a34a', fillColor: '#22c55e', fillOpacity: 0.95 })
        .bindTooltip('Origem', { permanent: true })
        .addTo(layers.marcadores);
    }
    if (destino) {
      L.circleMarker(destino, { radius: 8, color: '#d97706', fillColor: '#f59e0b', fillOpacity: 0.95 })
        .bindTooltip('Destino', { permanent: true })
        .addTo(layers.marcadores);
    }
    if (pontoAlerta) {
      L.circleMarker(pontoAlerta, { radius: 8, color: '#e5484d', fillOpacity: 0.95 })
        .bindTooltip('Novo alerta', { permanent: true })
        .addTo(layers.marcadores);
    }
  }, [
    regioesEvitar,
    alertasFiltrados,
    apoios,
    panicos,
    mostrarZonas,
    mostrarVias,
    mostrarAlertas,
    mostrarApoios,
    origem,
    destino,
    pontoAlerta,
  ]);

  async function calcularRotaSegura() {
    setErro('');
    setMsg('');
    if (!origem || !destino) {
      setErro('Marque origem e destino no mapa antes de calcular a rota.');
      return;
    }

    setCalculando(true);
    try {
      const rotasDiretas = await buscarRotasOsrm([origem, destino]);
      if (!rotasDiretas.length) throw new Error('Nenhuma rota encontrada entre esses pontos.');

      const avaliadas = rotasDiretas.map((r) => avaliarRota(r, regioesEvitar));
      const maisRapida = [...avaliadas].sort((a, b) => a.duracaoMin - b.duracaoMin)[0];
      let maisSegura = [...avaliadas].sort((a, b) => a.colisoes - b.colisoes || a.duracaoMin - b.duracaoMin)[0];

      if (maisSegura.colisoes > 0 && maisSegura.zonasAtingidas.length > 0) {
        const candidatos = [maisSegura];
        for (const zonaAlvo of maisSegura.zonasAtingidas.slice(0, 3)) {
          const wps = gerarWaypointsDesvio(origem, destino, zonaAlvo);
          for (const wp of wps) {
            const rotasDesvio = await buscarRotasOsrm([origem, wp, destino]);
            rotasDesvio.forEach((r) => candidatos.push(avaliarRota(r, regioesEvitar)));
          }
        }
        candidatos.sort((a, b) => a.colisoes - b.colisoes || a.duracaoMin - b.duracaoMin);
        maisSegura = candidatos[0];
      }

      layersRef.current?.rota.clearLayers();
      if (maisRapida.latlngs.length > 1) {
        L.polyline(maisRapida.latlngs, {
          color: '#64748b',
          weight: 4,
          dashArray: '8 8',
          opacity: 0.75,
        }).addTo(layersRef.current.rota);
      }
      const linhaSegura = L.polyline(maisSegura.latlngs, {
        color: '#16a34a',
        weight: 6,
      }).addTo(layersRef.current.rota);

      mapRef.current?.fitBounds(linhaSegura.getBounds(), { padding: [36, 36] });
      setRotaInfo({ maisSegura, maisRapida });

      if (maisSegura.colisoes === 0) {
        setMsg('Rota calculada desviando das zonas de risco.');
      } else {
        setMsg('Exibida a rota de menor colisão entre as alternativas encontradas.');
      }
    } catch (err) {
      setErro(err.message || 'Falha ao consultar serviço de rotas.');
    } finally {
      setCalculando(false);
    }
  }

  async function salvarAlertaNoMapa() {
    setErro('');
    setMsg('');
    if (!pontoAlerta) {
      setErro('Clique no mapa no modo "Marcar alerta" para escolher o local.');
      return;
    }

    const viaMaisProxima = vias
      .map((v) => {
        const c = coordsVia(v);
        const ref = c[Math.floor(c.length / 2)];
        return { id: v.id, dist: ref ? distanciaMetros(pontoAlerta, ref) : Infinity };
      })
      .sort((a, b) => a.dist - b.dist)[0];

    const segmentoMaisProximo = viaMaisProxima?.id ?? vias[0]?.id ?? null;
    const expira = new Date(Date.now() + 24 * 3600 * 1000).toISOString();

    const { error } = await supabase.from('alertas_urbanos').insert({
      usuario_id: 1,
      segmento_id: segmentoMaisProximo,
      tipo: tipoNovoAlerta,
      latitude: pontoAlerta[0],
      longitude: pontoAlerta[1],
      confirmacoes: Math.max(1, Number(minConfirmacoes) || 1),
      expira_em: expira,
    });

    if (error) {
      setErro(error.message);
      return;
    }

    setPontoAlerta(null);
    setMsg('Alerta salvo no banco e zona atualizada no mapa.');
    onReload?.();
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '360px 1fr', gap: 16, minHeight: '76vh' }}>
      <aside
        style={{
          background: '#16202a',
          color: '#e6edf3',
          borderRadius: 10,
          padding: 16,
          border: '1px solid #263543',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          maxHeight: '80vh',
          overflowY: 'auto',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0 }}>Consulta no Mapa</h3>
          <input
            type="time"
            value={hora}
            onChange={(e) => setHora(e.target.value)}
            style={{ background: '#0f151c', color: '#e6edf3', border: '1px solid #263543', borderRadius: 6, padding: 4 }}
          />
        </div>
        <small style={{ color: '#8fa1b3' }}>
          Faixa: <strong>{faixa}</strong> • Zonas: <strong>{regioesEvitar.length}</strong> • Alertas: <strong>{alertasFiltrados.length}</strong>
        </small>

        {erro && (
          <div style={{ background: '#3a1619', color: '#ff9ea2', padding: 8, borderRadius: 6, fontSize: 13 }}>
            {erro}
          </div>
        )}
        {msg && (
          <div style={{ background: '#133124', color: '#4cc38a', padding: 8, borderRadius: 6, fontSize: 13 }}>
            {msg}
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, fontSize: 13 }}>
          <label><input type="checkbox" checked={mostrarZonas} onChange={(e) => setMostrarZonas(e.target.checked)} /> Zonas</label>
          <label><input type="checkbox" checked={mostrarVias} onChange={(e) => setMostrarVias(e.target.checked)} /> Vias (BI)</label>
          <label><input type="checkbox" checked={mostrarAlertas} onChange={(e) => setMostrarAlertas(e.target.checked)} /> Alertas</label>
          <label><input type="checkbox" checked={mostrarApoios} onChange={(e) => setMostrarApoios(e.target.checked)} /> Abrigos</label>
          <label style={{ gridColumn: '1 / -1' }}>
            <input type="checkbox" checked={ignorarExpiracao} onChange={(e) => setIgnorarExpiracao(e.target.checked)} /> Manter alertas expirados na demo
          </label>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px', gap: 8 }}>
          <select
            value={filtroTipo}
            onChange={(e) => setFiltroTipo(e.target.value)}
            style={{ background: '#0f151c', color: '#e6edf3', border: '1px solid #263543', borderRadius: 6, padding: 8 }}
          >
            {tiposUnicos.map((t) => (
              <option key={t} value={t}>
                {t === 'todos' ? 'Todos os tipos' : t}
              </option>
            ))}
          </select>
          <input
            type="number"
            min="1"
            value={minConfirmacoes}
            onChange={(e) => setMinConfirmacoes(e.target.value)}
            title="Mínimo de confirmações"
            style={{ background: '#0f151c', color: '#e6edf3', border: '1px solid #263543', borderRadius: 6, padding: 8 }}
          />
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            onClick={() => setModoClique('rota')}
            style={{
              flex: 1,
              padding: 8,
              borderRadius: 6,
              border: '1px solid #263543',
              background: modoClique === 'rota' ? '#f2b84b' : '#0f151c',
              color: modoClique === 'rota' ? '#1b1405' : '#e6edf3',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Rota segura
          </button>
          <button
            type="button"
            onClick={() => setModoClique('alerta')}
            style={{
              flex: 1,
              padding: 8,
              borderRadius: 6,
              border: '1px solid #263543',
              background: modoClique === 'alerta' ? '#e5484d' : '#0f151c',
              color: '#fff',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Marcar alerta
          </button>
        </div>

        {modoClique === 'rota' ? (
          <div style={{ display: 'grid', gap: 8 }}>
            <small style={{ color: '#8fa1b3' }}>
              Origem: {origem ? `${origem[0].toFixed(4)}, ${origem[1].toFixed(4)}` : 'não marcada'}
              <br />
              Destino: {destino ? `${destino[0].toFixed(4)}, ${destino[1].toFixed(4)}` : 'não marcado'}
            </small>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                disabled={calculando}
                onClick={calcularRotaSegura}
                style={{ flex: 1, padding: 9, borderRadius: 6, border: 0, background: '#f2b84b', color: '#1b1405', fontWeight: 700, cursor: 'pointer' }}
              >
                {calculando ? 'Calculando...' : 'Calcular rota segura'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setOrigem(null);
                  setDestino(null);
                  setRotaInfo(null);
                  layersRef.current?.rota.clearLayers();
                }}
                style={{ padding: 9, borderRadius: 6, border: '1px solid #263543', background: 'transparent', color: '#e6edf3', cursor: 'pointer' }}
              >
                Limpar
              </button>
            </div>
            {rotaInfo && (
              <div style={{ background: '#0f151c', border: '1px solid #263543', borderRadius: 8, padding: 10, fontSize: 13 }}>
                <div>
                  <strong style={{ color: '#4cc38a' }}>Mais segura:</strong> {rotaInfo.maisSegura.duracaoMin} min •{' '}
                  {rotaInfo.maisSegura.distanciaM} m • {rotaInfo.maisSegura.colisoes} colisões
                </div>
                <div style={{ marginTop: 6, color: '#8fa1b3' }}>
                  <strong>Mais rápida (tracejada):</strong> {rotaInfo.maisRapida.duracaoMin} min • {rotaInfo.maisRapida.distanciaM} m
                </div>
              </div>
            )}
          </div>
        ) : (
          <div style={{ display: 'grid', gap: 8 }}>
            <select
              value={tipoNovoAlerta}
              onChange={(e) => setTipoNovoAlerta(e.target.value)}
              style={{ background: '#0f151c', color: '#e6edf3', border: '1px solid #263543', borderRadius: 6, padding: 8 }}
            >
              <option value="assalto_risco">Área de risco / ocorrência</option>
              <option value="assalto_ocorrido">Assalto ocorrido</option>
              <option value="poste_apagado">Poste apagado</option>
              <option value="alagamento">Alagamento</option>
              <option value="buraco_via">Buraco na via</option>
            </select>
            <button
              type="button"
              onClick={salvarAlertaNoMapa}
              style={{ padding: 9, borderRadius: 6, border: 0, background: '#e5484d', color: '#fff', fontWeight: 700, cursor: 'pointer' }}
            >
              Salvar alerta no mapa
            </button>
          </div>
        )}

        <div>
          <h4 style={{ margin: '4px 0 6px' }}>Regiões a evitar ({regioesEvitar.length})</h4>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {regioesEvitar.slice(0, 12).map((z) => (
              <button
                key={z.id}
                type="button"
                onClick={() => mapRef.current?.setView([z.lat, z.lng], 16)}
                style={{
                  textAlign: 'left',
                  background: '#0f151c',
                  border: '1px solid #263543',
                  borderRadius: 6,
                  padding: 8,
                  color: '#e6edf3',
                  cursor: 'pointer',
                  fontSize: 12,
                }}
              >
                <strong style={{ color: '#ff9ea2' }}>{z.titulo}</strong>
                <div style={{ color: '#8fa1b3' }}>{z.subtitulo}</div>
              </button>
            ))}
          </div>
        </div>

        {mostrarVias && (
          <div>
            <h4 style={{ margin: '4px 0 6px' }}>Vias no BI ({viasComRisco.length})</h4>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {viasComRisco.slice(0, 8).map((v) => (
                <div
                  key={v.id}
                  style={{
                    background: '#0f151c',
                    border: '1px solid #263543',
                    borderRadius: 6,
                    padding: 8,
                    fontSize: 12,
                  }}
                >
                  <strong>{v.nome_via}</strong>
                  <div style={{ color: '#8fa1b3' }}>
                    {v.bairro || 'Recife'} • Score ({faixa}): {v.scoreEfetivo ?? 'sem dado'}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </aside>

      <div
        ref={mapElRef}
        style={{
          width: '100%',
          minWidth: 0,
          height: '80vh',
          minHeight: 520,
          borderRadius: 10,
          overflow: 'hidden',
          border: '1px solid #263543',
        }}
      />
    </div>
  );
}