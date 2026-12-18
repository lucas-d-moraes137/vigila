import { useEffect, useMemo, useState } from 'react';
import { supabase } from './supabaseClient';
import MapaConsulta from './MapaConsulta';

const TIPOS_INICIAIS = [
  { valor: 'poste_apagado', label: 'Poste Apagado' },
  { valor: 'buraco_via', label: 'Buraco na Via' },
  { valor: 'alagamento', label: 'Alagamento' },
  { valor: 'semaforo_quebrado', label: 'Semáforo Quebrado' },
  { valor: 'obstrucao_via', label: 'Obstrução na Via' },
  { valor: 'assalto_risco', label: 'Área de Risco / Ocorrência' },
];

const CORES_GRAFICO = ['#2563eb', '#16a34a', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#db2777'];

function normalizarTipo(texto) {
  return texto
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

export default function App() {
  const [tela, setTela] = useState('bi'); // 'bi' | 'mapa'
  const [alertas, setAlertas] = useState([]);
  const [panicos, setPanicos] = useState([]);
  const [viasLista, setViasLista] = useState([]);
  const [vias, setVias] = useState({});
  const [status, setStatus] = useState('Conectando...');
  const [erro, setErro] = useState('');
  const [aviso, setAviso] = useState('');
  const [enviando, setEnviando] = useState(false);

  const [tipos, setTipos] = useState(TIPOS_INICIAIS);
  const [novoTipoTexto, setNovoTipoTexto] = useState('');

  const [tipoSelecionado, setTipoSelecionado] = useState('poste_apagado');
  const [segmentoId, setSegmentoId] = useState('');
  const [usuarioId, setUsuarioId] = useState(1);
  const [confirmacoes, setConfirmacoes] = useState(1);
  const [latitude, setLatitude] = useState(-8.0495);
  const [longitude, setLongitude] = useState(-34.8781);

  const [filtroTipo, setFiltroTipo] = useState('todos');
  const [buscaTexto, setBuscaTexto] = useState('');

  async function carregarDados() {
    try {
      const [resVias, resAlertas, resPanicos] = await Promise.all([
        supabase.from('segmentos_via').select('*'),
        supabase.from('alertas_urbanos').select('*').order('criado_em', { ascending: false }),
        supabase.from('eventos_panico').select('*').order('timestamp', { ascending: false }),
      ]);

      if (resVias.error) throw resVias.error;
      if (resAlertas.error) throw resAlertas.error;
      if (resPanicos.error) throw resPanicos.error;

      const listaVias = resVias.data || [];
      const mapaVias = {};
      listaVias.forEach((v) => {
        mapaVias[v.id] = v;
      });

      setViasLista(listaVias);
      setVias(mapaVias);
      if (listaVias.length > 0) {
        setSegmentoId((atual) => atual || String(listaVias[0].id));
      }

      const listaAlertas = resAlertas.data || [];
      setAlertas(listaAlertas);
      setPanicos(resPanicos.data || []);

      setTipos((prev) => {
        const mapa = new Map(prev.map((t) => [t.valor, t]));
        listaAlertas.forEach((a) => {
          if (a.tipo && !mapa.has(a.tipo)) {
            mapa.set(a.tipo, {
              valor: a.tipo,
              label: a.tipo.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
            });
          }
        });
        return Array.from(mapa.values());
      });

      setErro('');
    } catch (err) {
      setErro(err.message || 'Erro ao buscar dados no Supabase');
    }
  }

  useEffect(() => {
    carregarDados();

    const canal = supabase
      .channel('vigila-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'alertas_urbanos' }, () => carregarDados())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'eventos_panico' }, () => carregarDados())
      .subscribe((st) => setStatus(st === 'SUBSCRIBED' ? 'Ao vivo' : st));

    return () => {
      supabase.removeChannel(canal);
    };
  }, []);

  function adicionarTipo(e) {
    e.preventDefault();
    setErro('');
    setAviso('');
    const slug = normalizarTipo(novoTipoTexto);
    if (!slug) return setErro('Informe um nome válido para criar o tipo de alerta.');

    if (!tipos.some((t) => t.valor === slug)) {
      setTipos((prev) => [...prev, { valor: slug, label: novoTipoTexto.trim() }]);
    }
    setTipoSelecionado(slug);
    setNovoTipoTexto('');
    setAviso(`Tipo "${slug}" pronto para uso.`);
  }

  function removerTipo(valorTipo) {
    setErro('');
    setAviso('');
    if (alertas.some((a) => a.tipo === valorTipo)) {
      return setErro(`Não dá para remover "${valorTipo}" enquanto existirem alertas usando esse tipo.`);
    }
    const restantes = tipos.filter((t) => t.valor !== valorTipo);
    setTipos(restantes);
    if (tipoSelecionado === valorTipo && restantes.length > 0) setTipoSelecionado(restantes[0].valor);
    if (filtroTipo === valorTipo) setFiltroTipo('todos');
  }

  async function adicionarAlerta(e) {
    e.preventDefault();
    setErro('');
    setAviso('');
    if (!segmentoId) return setErro('Selecione uma via antes de adicionar o alerta.');

    setEnviando(true);
    const expira = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const { error } = await supabase.from('alertas_urbanos').insert({
      usuario_id: Number(usuarioId),
      segmento_id: Number(segmentoId),
      tipo: tipoSelecionado,
      latitude: Number(latitude),
      longitude: Number(longitude),
      confirmacoes: Number(confirmacoes),
      expira_em: expira,
    });
    setEnviando(false);

    if (error) setErro(error.message);
    else {
      setAviso('Alerta adicionado com sucesso.');
      carregarDados();
    }
  }

  async function removerAlerta(id) {
    const { error } = await supabase.from('alertas_urbanos').delete().eq('id', id);
    if (error) setErro(`Erro ao remover alerta #${id}: ${error.message}`);
    else {
      setAlertas((prev) => prev.filter((item) => item.id !== id));
      setAviso(`Alerta #${id} removido.`);
    }
  }

  async function confirmarAlerta(alerta) {
    const { error } = await supabase
      .from('alertas_urbanos')
      .update({ confirmacoes: (alerta.confirmacoes || 0) + 1 })
      .eq('id', alerta.id);
    if (error) setErro(error.message);
    else carregarDados();
  }

  const alertasFiltrados = useMemo(() => {
    return alertas.filter((a) => {
      const bateTipo = filtroTipo === 'todos' || a.tipo === filtroTipo;
      const viaNome = (vias[a.segmento_id]?.nome_via || '').toLowerCase();
      const bairroNome = (vias[a.segmento_id]?.bairro || '').toLowerCase();
      const termo = buscaTexto.trim().toLowerCase();
      const bateBusca =
        !termo ||
        String(a.id).includes(termo) ||
        (a.tipo || '').toLowerCase().includes(termo) ||
        viaNome.includes(termo) ||
        bairroNome.includes(termo);
      return bateTipo && bateBusca;
    });
  }, [alertas, filtroTipo, buscaTexto, vias]);

  const dadosPorTipo = useMemo(() => {
    const contagem = {};
    alertas.forEach((a) => {
      const k = a.tipo || 'sem_tipo';
      contagem[k] = (contagem[k] || 0) + 1;
    });
    return Object.entries(contagem)
      .map(([tipo, quantidade], idx) => ({ tipo, quantidade, cor: CORES_GRAFICO[idx % CORES_GRAFICO.length] }))
      .sort((a, b) => b.quantidade - a.quantidade);
  }, [alertas]);

  const dadosPorBairro = useMemo(() => {
    const soma = {};
    alertas.forEach((a) => {
      const b = vias[a.segmento_id]?.bairro || 'Sem bairro';
      soma[b] = (soma[b] || 0) + (a.confirmacoes || 1);
    });
    return Object.entries(soma)
      .map(([bairro, total]) => ({ bairro, total }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 6);
  }, [alertas, vias]);

  const maxTipo = Math.max(1, ...dadosPorTipo.map((d) => d.quantidade));
  const maxBairro = Math.max(1, ...dadosPorBairro.map((d) => d.total));
  const totalConfirmacoes = alertas.reduce((acc, item) => acc + (item.confirmacoes || 0), 0);
  const confirmadosRota = alertas.filter((item) => item.confirmacoes >= 2).length;
  const panicosAtivos = panicos.filter((p) => p.status === 'ativo').length;

  const inputStyle = {
    width: '100%',
    padding: '8px 10px',
    borderRadius: 6,
    border: '1px solid #d1d5db',
    boxSizing: 'border-box',
    marginTop: 4,
  };

  return (
    <div style={{ fontFamily: 'sans-serif', maxWidth: 1160, margin: '0 auto', padding: 24 }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ margin: 0 }}>Vigila — BI em Tempo Real</h1>
          <small style={{ color: '#555' }}>Fonte transacional (public) + camada analítica sincronizada (bi)</small>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            onClick={() => setTela('bi')}
            style={{
              padding: '8px 14px',
              borderRadius: 8,
              border: '1px solid #111827',
              background: tela === 'bi' ? '#111827' : '#fff',
              color: tela === 'bi' ? '#fff' : '#111827',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Tela 1: BI & Alertas
          </button>
          <button
            type="button"
            onClick={() => setTela('mapa')}
            style={{
              padding: '8px 14px',
              borderRadius: 8,
              border: '1px solid #111827',
              background: tela === 'mapa' ? '#111827' : '#fff',
              color: tela === 'mapa' ? '#fff' : '#111827',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Tela 2: Consultar Mapa
          </button>
          <span
            style={{
              padding: '6px 12px',
              borderRadius: 999,
              background: status === 'Ao vivo' ? '#dcfce7' : '#fef9c3',
              color: status === 'Ao vivo' ? '#166534' : '#854d0e',
              fontWeight: 600,
            }}
          >
            ● {status}
          </span>
        </div>
      </header>

      {erro && (
        <div style={{ marginTop: 14, padding: 12, background: '#fee2e2', color: '#991b1b', borderRadius: 6 }}>
          Erro: {erro}
        </div>
      )}
      {aviso && (
        <div style={{ marginTop: 14, padding: 12, background: '#ecfdf5', color: '#065f46', borderRadius: 6 }}>
          {aviso}
        </div>
      )}

      {tela === 'mapa' ? (
        <div style={{ marginTop: 18 }}>
          <MapaConsulta
            alertas={alertas}
            vias={viasLista}
            panicos={panicos}
            onReload={carregarDados}
          />
        </div>
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12, margin: '18px 0' }}>
            <div style={{ padding: 14, border: '1px solid #e5e7eb', borderRadius: 8 }}>
              <small>Total de Alertas</small>
              <h2 style={{ margin: '6px 0 0' }}>{alertas.length}</h2>
            </div>
            <div style={{ padding: 14, border: '1px solid #e5e7eb', borderRadius: 8 }}>
              <small>Confirmações</small>
              <h2 style={{ margin: '6px 0 0' }}>{totalConfirmacoes}</h2>
            </div>
            <div style={{ padding: 14, border: '1px solid #e5e7eb', borderRadius: 8 }}>
              <small>Pesam na Rota (&gt;= 2)</small>
              <h2 style={{ margin: '6px 0 0' }}>{confirmadosRota}</h2>
            </div>
            <div style={{ padding: 14, border: '1px solid #e5e7eb', borderRadius: 8 }}>
              <small>Pânicos Ativos</small>
              <h2 style={{ margin: '6px 0 0' }}>{panicosAtivos}</h2>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 16, marginBottom: 20 }}>
            <div style={{ padding: 16, border: '1px solid #e5e7eb', borderRadius: 8 }}>
              <h3 style={{ margin: '0 0 12px' }}>Alertas por Tipo</h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {dadosPorTipo.map((item) => (
                  <div key={item.tipo}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                      <strong>{item.tipo}</strong>
                      <span>{item.quantidade}</span>
                    </div>
                    <svg width="100%" height="14" style={{ marginTop: 4, display: 'block' }}>
                      <rect x="0" y="0" width="100%" height="14" rx="6" fill="#f3f4f6" />
                      <rect x="0" y="0" width={`${Math.round((item.quantidade / maxTipo) * 100)}%`} height="14" rx="6" fill={item.cor} />
                    </svg>
                  </div>
                ))}
              </div>
            </div>

            <div style={{ padding: 16, border: '1px solid #e5e7eb', borderRadius: 8 }}>
              <h3 style={{ margin: '0 0 12px' }}>Confirmações por Bairro</h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {dadosPorBairro.map((item, idx) => (
                  <div key={item.bairro}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                      <strong>{item.bairro}</strong>
                      <span>{item.total}</span>
                    </div>
                    <svg width="100%" height="14" style={{ marginTop: 4, display: 'block' }}>
                      <rect x="0" y="0" width="100%" height="14" rx="6" fill="#f3f4f6" />
                      <rect x="0" y="0" width={`${Math.round((item.total / maxBairro) * 100)}%`} height="14" rx="6" fill={CORES_GRAFICO[(idx + 2) % CORES_GRAFICO.length]} />
                    </svg>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div style={{ padding: 16, border: '1px solid #e5e7eb', borderRadius: 8, background: '#f9fafb', marginBottom: 16 }}>
            <h3 style={{ marginTop: 0, marginBottom: 10 }}>Tipos de Alerta (Criar / Remover)</h3>
            <form onSubmit={adicionarTipo} style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
              <input
                type="text"
                placeholder="Novo tipo de alerta (ex: Queda de Árvore)"
                value={novoTipoTexto}
                onChange={(e) => setNovoTipoTexto(e.target.value)}
                style={{ ...inputStyle, marginTop: 0, flex: 1 }}
              />
              <button type="submit" style={{ padding: '8px 14px', borderRadius: 6, border: 0, background: '#2563eb', color: '#fff', fontWeight: 600, cursor: 'pointer' }}>
                + Criar Tipo
              </button>
            </form>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {tipos.map((t) => (
                <span
                  key={t.valor}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '4px 10px',
                    borderRadius: 999,
                    background: tipoSelecionado === t.valor ? '#dbeafe' : '#e5e7eb',
                    fontSize: 12,
                    fontWeight: 600,
                  }}
                >
                  <span style={{ cursor: 'pointer' }} onClick={() => setTipoSelecionado(t.valor)}>
                    {t.label} ({t.valor})
                  </span>
                  <button type="button" onClick={() => removerTipo(t.valor)} style={{ border: 0, background: 'transparent', color: '#991b1b', cursor: 'pointer', fontWeight: 700 }}>
                    ×
                  </button>
                </span>
              ))}
            </div>
          </div>

          <form onSubmit={adicionarAlerta} style={{ padding: 16, border: '1px solid #e5e7eb', borderRadius: 8, background: '#f9fafb', marginBottom: 20 }}>
            <h3 style={{ marginTop: 0, marginBottom: 12 }}>Adicionar Alerta</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
              <div>
                <label style={{ fontSize: 13, fontWeight: 600 }}>Tipo</label>
                <select value={tipoSelecionado} onChange={(e) => setTipoSelecionado(e.target.value)} style={inputStyle}>
                  {tipos.map((t) => (
                    <option key={t.valor} value={t.valor}>{t.label} ({t.valor})</option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ fontSize: 13, fontWeight: 600 }}>Via (segmentos_via)</label>
                <select value={segmentoId} onChange={(e) => setSegmentoId(e.target.value)} style={inputStyle} required>
                  {viasLista.map((v) => (
                    <option key={v.id} value={v.id}>{v.id} — {v.nome_via} ({v.bairro})</option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ fontSize: 13, fontWeight: 600 }}>Confirmações</label>
                <input type="number" min="1" value={confirmacoes} onChange={(e) => setConfirmacoes(e.target.value)} style={inputStyle} required />
              </div>
              <div>
                <label style={{ fontSize: 13, fontWeight: 600 }}>ID Usuário</label>
                <input type="number" min="1" value={usuarioId} onChange={(e) => setUsuarioId(e.target.value)} style={inputStyle} required />
              </div>
              <div>
                <label style={{ fontSize: 13, fontWeight: 600 }}>Latitude</label>
                <input type="number" step="any" value={latitude} onChange={(e) => setLatitude(e.target.value)} style={inputStyle} required />
              </div>
              <div>
                <label style={{ fontSize: 13, fontWeight: 600 }}>Longitude</label>
                <input type="number" step="any" value={longitude} onChange={(e) => setLongitude(e.target.value)} style={inputStyle} required />
              </div>
            </div>
            <button type="submit" disabled={enviando} style={{ marginTop: 14, padding: '10px 18px', borderRadius: 6, border: 0, background: '#111827', color: '#fff', fontWeight: 600, cursor: 'pointer' }}>
              {enviando ? 'Adicionando...' : '+ Adicionar Alerta'}
            </button>
          </form>

          <div style={{ display: 'flex', gap: 10, marginBottom: 12 }}>
            <select value={filtroTipo} onChange={(e) => setFiltroTipo(e.target.value)} style={{ padding: '8px 10px', borderRadius: 6, border: '1px solid #d1d5db' }}>
              <option value="todos">Todos os tipos</option>
              {tipos.map((t) => (
                <option key={t.valor} value={t.valor}>{t.label} ({t.valor})</option>
              ))}
            </select>
            <input type="text" placeholder="Consultar por ID, tipo, via ou bairro..." value={buscaTexto} onChange={(e) => setBuscaTexto(e.target.value)} style={{ flex: 1, padding: '8px 10px', borderRadius: 6, border: '1px solid #d1d5db' }} />
            <button type="button" onClick={carregarDados} style={{ padding: '8px 14px', borderRadius: 6, border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer', fontWeight: 600 }}>
              Atualizar
            </button>
          </div>

          <table width="100%" cellPadding="10" style={{ borderCollapse: 'collapse', border: '1px solid #e5e7eb' }}>
            <thead style={{ background: '#f3f4f6', textAlign: 'left' }}>
              <tr>
                <th>ID</th>
                <th>Tipo</th>
                <th>Via</th>
                <th>Bairro</th>
                <th>Confirmações</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {alertasFiltrados.length === 0 ? (
                <tr>
                  <td colSpan="6" style={{ textAlign: 'center', color: '#6b7280' }}>Nenhum alerta encontrado para o filtro atual.</td>
                </tr>
              ) : (
                alertasFiltrados.map((a) => (
                  <tr key={a.id} style={{ borderTop: '1px solid #e5e7eb' }}>
                    <td>{a.id}</td>
                    <td>{a.tipo}</td>
                    <td>{vias[a.segmento_id]?.nome_via || '—'}</td>
                    <td>{vias[a.segmento_id]?.bairro || '—'}</td>
                    <td><strong>{a.confirmacoes}</strong></td>
                    <td style={{ display: 'flex', gap: 8 }}>
                      <button type="button" onClick={() => confirmarAlerta(a)} style={{ padding: '4px 10px', borderRadius: 4, border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer' }}>+1 Confirmar</button>
                      <button type="button" onClick={() => removerAlerta(a.id)} style={{ padding: '4px 10px', borderRadius: 4, border: '1px solid #fecaca', background: '#fee2e2', color: '#991b1b', cursor: 'pointer', fontWeight: 600 }}>Remover</button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}