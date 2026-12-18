import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { supabase } from './supabaseClient';

const CENTRO_RECIFE = [-8.06, -34.875];

function faixaPorHora(horaStr) {
  const [h, m] = (horaStr || '12:00').split(':').map(Number);
  const mins = (h || 0) * 60 + (m || 0);
  if (mins >= 330 && mins < 720) return 'manha';
  if (mins >= 720 && mins < 1050) return 'tarde';
  if (mins >= 1050) return 'noite';
  return 'madrugada';
}

function corRisco(score) {
  if (score == null) return '#8fa1b3';
  if (score < 35) return '#4cc38a';
  if (score < 65) return '#f2b84b';
  return '#e5484d';
}

function coordsVia(via) {
  if (!via?.coordenadas_geojson) return [];
  const geo =
    typeof via.coordenadas_geojson === 'string'
      ? JSON.parse(via.coordenadas_geojson)
      : via.coordenadas_geojson;
  return (geo.coordinates || []).map(([lng, lat]) => [lat, lng]);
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

  // Camadas e filtros de consulta
  const [mostrarZonas, setMostrarZonas] = useState(true);
  const [mostrarVias, setMostrarVias] = useState(true);
  const [mostrarAlertas, setMostrarAlertas] = useState(true);
  const [mostrarApoios, setMostrarApoios] = useState(true);
  const [filtroTipo, setFiltroTipo] = useState('todos');
  const [minConfirmacoes, setMinConfirmacoes] = useState(1);

  // Origem/destino para rota segura
  const [modoClique, setModoClique] = useState('rota'); // 'rota' | 'alerta'
  const [origem, setOrigem] = useState(null);
  const [destino, setDestino] = useState(null);
  const [pontoAlerta, setPontoAlerta] = useState(null);
  const [tipoNovoAlerta, setTipoNovoAlerta] = useState('assalto_ocorrido');
  const [rotaInfo, setRotaInfo] = useState(null);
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
    return alertas.filter((a) => {
      const okTipo = filtroTipo === 'todos' || a.tipo === filtroTipo;
      const okConf = (a.confirmacoes || 0) >= Number(minConfirmacoes);
      return okTipo && okConf && a.latitude != null && a.longitude != null;
    });
  }, [alertas, filtroTipo, minConfirmacoes]);

  const regioesEvitar = useMemo(() => {
    const zonas = [];

    alertasFiltrados.forEach((a) => {
      const raio =
        a.tipo === 'assalto_ocorrido' || a.tipo === 'assalto_risco'
          ? 190
          : (a.confirmacoes || 1) >= 2
            ? 150
            : 110;
      zonas.push({
        id: `alerta-${a.id}`,
        titulo: (a.tipo || 'alerta').replace(/_/g, ' '),
        subtitulo: `${a.confirmacoes || 1} confirmação(ões) • ${mapaVias[a.segmento_id]?.bairro || 'Sem bairro'}`,
        lat: Number(a.latitude),
        lng: Number(a.longitude),
        raio,
      });
    });

    vias.forEach((v) => {
      const score = riscosHorario[v.id] ?? v.score_risco ?? null;
      if ((score ?? 0) >= 65) {
        const coords = coordsVia(v);
        if (coords.length) {
          const meio = coords[Math.floor(coords.length / 2)];
          zonas.push({
            id: `via-${v.id}`,
            titulo: `${v.nome_via} (${v.bairro || 'Via'})`,
            subtitulo: `Score de risco (${faixa}): ${score}/100`,
            lat: meio[0],
            lng: meio[1],
            raio: 165,
          });
        }
      }
    });

    return zonas;
  }, [alertasFiltrados, vias, riscosHorario, faixa, mapaVias]);

  // Busca apoios e scores da faixa horária no Supabase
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
        // Ignora caso alguma tabela opcional ainda não exista no schema public
      }
    }
    buscarExtras();
    return () => {
      ativo = false;
    };
  }, [faixa]);

  // Inicializa Leaflet uma única vez (OpenStreetMap sem marca-d'água)
  useEffect(() => {
    if (!mapElRef.current || mapRef.current) return;

    const map = L.map(mapElRef.current).setView(CENTRO_RECIFE, 14);

    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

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

  // Clique no mapa conforme modo atual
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
        setMsg('Origem marcada. Clique em outro ponto para o destino.');
      } else {
        setDestino(p);
        setMsg('Destino marcado. Clique em "Calcular rota segura".');
      }
    };

    map.on('click', onClick);
    return () => map.off('click', onClick);
  }, [modoClique, origem, destino]);

  // Atualiza camadas de dados no mapa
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
          radius: z.raio,
          color: '#e5484d',
          weight: 2,
          dashArray: '5 5',
          fillColor: '#e5484d',
          fillOpacity: 0.22,
        })
          .bindPopup(`<b>Evitar: ${z.titulo}</b><br/>${z.subtitulo}`)
          .addTo(layers.zonas);
      });
    }

    if (mostrarVias) {
      vias.forEach((v) => {
        const coords = coordsVia(v);
        if (!coords.length) return;
        const score = riscosHorario[v.id] ?? v.score_risco ?? null;
        L.polyline(coords, {
          color: corRisco(score),
          weight: 5,
          opacity: 0.85,
        })
          .bindPopup(`<b>${v.nome_via}</b><br/>${v.bairro || '—'}<br/>Risco (${faixa}): ${score ?? 'sem dado'}`)
          .addTo(layers.vias);
      });
    }

    if (mostrarAlertas) {
      alertasFiltrados.forEach((a) => {
        L.circleMarker([a.latitude, a.longitude], {
          radius: 7,
          color: '#f2b84b',
          fillColor: '#e5484d',
          fillOpacity: 0.85,
        })
          .bindPopup(
            `<b>${(a.tipo || 'alerta').replace(/_/g, ' ')}</b><br/>Confirmações: ${a.confirmacoes || 1}`
          )
          .addTo(layers.alertas);
      });
    }

    if (mostrarApoios) {
      apoios.forEach((ap) => {
        if (ap.latitude == null || ap.longitude == null) return;
        L.circleMarker([ap.latitude, ap.longitude], {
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
        L.circleMarker([p.latitude, p.longitude], {
          radius: 10,
          color: '#fff',
          fillColor: '#dc2626',
          fillOpacity: 0.95,
        })
          .bindPopup(`<b>Pânico ativo #${p.id}</b>`)
          .addTo(layers.panicos);
      });

    if (origem) {
      L.circleMarker(origem, { radius: 8, color: '#4cc38a', fillOpacity: 0.95 })
        .bindTooltip('Origem', { permanent: true })
        .addTo(layers.marcadores);
    }
    if (destino) {
      L.circleMarker(destino, { radius: 8, color: '#f2b84b', fillOpacity: 0.95 })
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
    vias,
    alertasFiltrados,
    apoios,
    panicos,
    riscosHorario,
    faixa,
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

    try {
      const url = `https://routing.openstreetmap.de/routed-foot/route/v1/foot/${origem[1]},${origem[0]};${destino[1]},${destino[0]}?alternatives=true&overview=full&geometries=geojson`;
      const resp = await fetch(url);
      const json = await resp.json();
      if (!json.routes?.length) throw new Error('Nenhuma rota encontrada entre esses pontos.');

      const avaliadas = json.routes.map((r) => {
        const coords = r.geometry.coordinates;
        let colisoes = 0;
        coords.forEach(([lng, lat]) => {
          regioesEvitar.forEach((z) => {
            if (distanciaMetros([lat, lng], [z.lat, z.lng]) <= z.raio + 35) {
              colisoes += 1;
            }
          });
        });
        return {
          latlngs: coords.map(([lng, lat]) => [lat, lng]),
          distanciaM: Math.round(r.distance),
          duracaoMin: Math.round(r.duration / 60),
          colisoes,
        };
      });

      const maisSegura = [...avaliadas].sort((a, b) => a.colisoes - b.colisoes || a.duracaoMin - b.duracaoMin)[0];
      const maisRapida = [...avaliadas].sort((a, b) => a.duracaoMin - b.duracaoMin)[0];

      layersRef.current?.rota.clearLayers();
      if (maisRapida !== maisSegura) {
        L.polyline(maisRapida.latlngs, { color: '#8fa1b3', weight: 4, dashArray: '8 8' }).addTo(
          layersRef.current.rota
        );
      }
      const linhaSegura = L.polyline(maisSegura.latlngs, { color: '#f2b84b', weight: 6 }).addTo(
        layersRef.current.rota
      );
      mapRef.current?.fitBounds(linhaSegura.getBounds(), { padding: [36, 36] });

      setRotaInfo({ maisSegura, maisRapida });
    } catch (err) {
      setErro(err.message || 'Falha ao consultar serviço de rotas.');
    }
  }

  async function salvarAlertaNoMapa() {
    setErro('');
    setMsg('');
    if (!pontoAlerta) {
      setErro('Clique no mapa no modo "Marcar alerta" para escolher o local.');
      return;
    }

    const segmentoMaisProximo = vias[0]?.id ?? null;
    const expira = new Date(Date.now() + 24 * 3600 * 1000).toISOString();

    const { error } = await supabase.from('alertas_urbanos').insert({
      usuario_id: 1,
      segmento_id: segmentoMaisProximo,
      tipo: tipoNovoAlerta,
      latitude: pontoAlerta[0],
      longitude: pontoAlerta[1],
      confirmacoes: 1,
      expira_em: expira,
    });

    if (error) {
      setErro(error.message);
      return;
    }

    setPontoAlerta(null);
    setMsg('Alerta salvo no banco e região a evitar atualizada no mapa.');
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
          Faixa ativa: <strong>{faixa}</strong> • Regiões a evitar: <strong>{regioesEvitar.length}</strong>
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

        {/* Camadas */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, fontSize: 13 }}>
          <label><input type="checkbox" checked={mostrarZonas} onChange={(e) => setMostrarZonas(e.target.checked)} /> Evitar zonas</label>
          <label><input type="checkbox" checked={mostrarVias} onChange={(e) => setMostrarVias(e.target.checked)} /> Vias</label>
          <label><input type="checkbox" checked={mostrarAlertas} onChange={(e) => setMostrarAlertas(e.target.checked)} /> Alertas</label>
          <label><input type="checkbox" checked={mostrarApoios} onChange={(e) => setMostrarApoios(e.target.checked)} /> Abrigos</label>
        </div>

        {/* Filtros */}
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

        {/* Modo de clique */}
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
                onClick={calcularRotaSegura}
                style={{ flex: 1, padding: 9, borderRadius: 6, border: 0, background: '#f2b84b', color: '#1b1405', fontWeight: 700, cursor: 'pointer' }}
              >
                Calcular rota segura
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
                  <strong style={{ color: '#f2b84b' }}>Mais segura:</strong> {rotaInfo.maisSegura.duracaoMin} min •{' '}
                  {rotaInfo.maisSegura.distanciaM} m • {rotaInfo.maisSegura.colisoes} trechos perto de zonas
                </div>
                <div style={{ marginTop: 6, color: '#8fa1b3' }}>
                  <strong>Mais rápida:</strong> {rotaInfo.maisRapida.duracaoMin} min • {rotaInfo.maisRapida.distanciaM} m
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