// Painel lateral — dispara a varredura no WhatsApp Web, acompanha o
// progresso e consolida as métricas a partir dos resultados salvos.

'use strict';

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------
// Período
// ---------------------------------------------------------------

function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function endOfDay(d) { const x = new Date(d); x.setHours(23, 59, 59, 999); return x; }

function resolvePeriod() {
  const now = new Date();
  switch ($('period').value) {
    case 'today':
      return { since: startOfDay(now).getTime(), until: endOfDay(now).getTime() };
    case 'yesterday': {
      const y = new Date(now); y.setDate(y.getDate() - 1);
      return { since: startOfDay(y).getTime(), until: endOfDay(y).getTime() };
    }
    case '7d': {
      const s = new Date(now); s.setDate(s.getDate() - 6);
      return { since: startOfDay(s).getTime(), until: endOfDay(now).getTime() };
    }
    case '30d': {
      const s = new Date(now); s.setDate(s.getDate() - 29);
      return { since: startOfDay(s).getTime(), until: endOfDay(now).getTime() };
    }
    case 'custom': {
      const from = $('date-from').valueAsDate;
      const to = $('date-to').valueAsDate;
      if (!from || !to) throw new Error('Preencha as duas datas do período personalizado.');
      // input date usa UTC; normaliza para o fuso local
      const f = new Date(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
      const t = new Date(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate());
      return { since: startOfDay(f).getTime(), until: endOfDay(t).getTime() };
    }
  }
}

$('period').addEventListener('change', () => {
  $('custom-range').classList.toggle('hidden', $('period').value !== 'custom');
});

// ---------------------------------------------------------------
// Varredura
// ---------------------------------------------------------------

async function findWhatsAppTab() {
  const tabs = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
  return tabs[0] || null;
}

function setStatus(text, isError = false) {
  const el = $('status');
  el.textContent = text;
  el.classList.toggle('hidden', !text);
  el.classList.toggle('error', isError);
}

function setRunning(running) {
  $('btn-start').classList.toggle('hidden', running);
  $('btn-stop').classList.toggle('hidden', !running);
}

$('btn-start').addEventListener('click', async () => {
  try {
    const period = resolvePeriod();
    const tab = await findWhatsAppTab();
    if (!tab) {
      setStatus('Abra o WhatsApp Web (web.whatsapp.com) em uma aba antes de iniciar.', true);
      return;
    }

    let ping;
    try {
      ping = await chrome.tabs.sendMessage(tab.id, { type: 'PING' });
    } catch (_) {
      setStatus('A extensão ainda não está ativa na aba do WhatsApp. Recarregue a aba do WhatsApp Web (F5) e tente de novo.', true);
      return;
    }
    if (!ping || !ping.loaded) {
      setStatus('O WhatsApp Web ainda não terminou de carregar. Aguarde a lista de conversas aparecer.', true);
      return;
    }

    setRunning(true);
    setStatus('Iniciando varredura…');
    await chrome.tabs.sendMessage(tab.id, {
      type: 'START_SCAN',
      options: {
        sinceTimestamp: period.since,
        untilTimestamp: period.until,
        maxChats: Math.max(1, parseInt($('max-chats').value, 10) || 30),
        captureAudio: $('capture-audio').checked,
      },
    });
  } catch (err) {
    setStatus(err.message, true);
    setRunning(false);
  }
});

$('btn-stop').addEventListener('click', async () => {
  const tab = await findWhatsAppTab();
  if (tab) await chrome.tabs.sendMessage(tab.id, { type: 'ABORT_SCAN' }).catch(() => {});
  setStatus('Interrompendo…');
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type !== 'SCAN_PROGRESS') return;
  const pct = msg.total ? ` (${msg.done}/${msg.total})` : '';
  setStatus(`${msg.detail}${pct}`, msg.stage === 'erro');
  if (msg.stage === 'fim' || msg.stage === 'abortado') {
    setRunning(false);
  }
  if (msg.stage === 'concluida' || msg.stage === 'fim' || msg.stage === 'abortado') {
    render();
  }
});

// ---------------------------------------------------------------
// Consolidação e renderização
// ---------------------------------------------------------------

const STATUS_LABELS = {
  sem_resposta: ['Sem resposta', 'bad'],
  em_conversa: ['Em conversa', 'neutral'],
  orcamento_enviado: ['Orçamento enviado', 'warn'],
  agendado: ['Agendado', ''],
  compareceu: ['Compareceu', ''],
  vendido: ['Vendido', ''],
  perdido: ['Perdido', 'bad'],
};

async function getResults() {
  const stored = await chrome.storage.local.get('results');
  return Object.values(stored.results || {}).sort((a, b) => b.analyzedAt - a.analyzedAt);
}

function aggregate(items) {
  const agg = {
    total: items.length,
    novosLeads: 0,
    agendaram: 0,
    agendaramNoPeriodo: 0,
    orcamentos: 0,
    compareceram: 0,
    compraram: 0,
    perdidos: 0,
    semResposta: 0,
    valorTotal: 0,
    somaQualidade: 0,
    comQualidade: 0,
    porPublico: {},
  };

  for (const item of items) {
    const a = item.analysis || {};
    if (a.novo_lead) agg.novosLeads++;
    if (a.agendou) agg.agendaram++;
    if (a.agendou_no_periodo) agg.agendaramNoPeriodo++;
    if (a.recebeu_orcamento) agg.orcamentos++;
    if (a.compareceu) agg.compareceram++;
    if (a.comprou) agg.compraram++;
    if (a.status_funil === 'perdido') agg.perdidos++;
    if (a.status_funil === 'sem_resposta') agg.semResposta++;
    if (typeof a.valor_negociado === 'number') agg.valorTotal += a.valor_negociado;
    if (typeof a.qualidade_atendimento === 'number') {
      agg.somaQualidade += a.qualidade_atendimento;
      agg.comQualidade++;
    }

    const pub = a.publico || '—';
    if (!agg.porPublico[pub]) {
      agg.porPublico[pub] = { leads: 0, agendaram: 0, orcamentos: 0, compareceram: 0, compraram: 0 };
    }
    const p = agg.porPublico[pub];
    p.leads++;
    if (a.agendou) p.agendaram++;
    if (a.recebeu_orcamento) p.orcamentos++;
    if (a.compareceu) p.compareceram++;
    if (a.comprou) p.compraram++;
  }
  return agg;
}

const fmtBRL = (v) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const pct = (num, den) => (den ? `${Math.round((num / den) * 100)}%` : '—');

function metricCard(value, label) {
  const div = document.createElement('div');
  div.className = 'metric';
  const v = document.createElement('div');
  v.className = 'value';
  v.textContent = value;
  const l = document.createElement('div');
  l.className = 'label';
  l.textContent = label;
  div.append(v, l);
  return div;
}

function renderMetrics(agg) {
  const grid = $('metrics');
  grid.replaceChildren(
    metricCard(agg.total, 'Conversas analisadas'),
    metricCard(agg.novosLeads, 'Leads novos no período'),
    metricCard(agg.agendaram, `Agendaram (${agg.agendaramNoPeriodo} no período)`),
    metricCard(agg.orcamentos, 'Receberam orçamento'),
    metricCard(agg.compareceram, 'Compareceram'),
    metricCard(agg.compraram, 'Compraram'),
    metricCard(agg.valorTotal ? fmtBRL(agg.valorTotal) : '—', 'Valor negociado'),
    metricCard(agg.comQualidade ? (agg.somaQualidade / agg.comQualidade).toFixed(1) : '—', 'Nota média do atendimento'),
  );
}

function renderFunnel(agg) {
  const steps = [
    ['Leads', agg.total],
    ['Orçamento', agg.orcamentos],
    ['Agendaram', agg.agendaram],
    ['Compareceram', agg.compareceram],
    ['Compraram', agg.compraram],
  ];
  const max = Math.max(1, ...steps.map(([, v]) => v));
  const container = $('funnel');
  container.replaceChildren(...steps.map(([label, value], i) => {
    const step = document.createElement('div');
    step.className = 'funnel-step';
    const cap = document.createElement('div');
    cap.className = 'cap';
    const rate = i === 0 ? '' : ` · ${pct(value, agg.total)} dos leads`;
    cap.textContent = `${label}${rate}`;
    const bar = document.createElement('div');
    bar.className = 'bar';
    bar.style.width = `${Math.max(8, (value / max) * 100)}%`;
    bar.textContent = value;
    step.append(cap, bar);
    return step;
  }));
}

function renderAudiences(agg) {
  const entries = Object.entries(agg.porPublico)
    .sort(([a], [b]) => (a === '—' ? 1 : b === '—' ? -1 : a.localeCompare(b)));

  const table = document.createElement('table');
  table.className = 'audiences';
  const head = table.insertRow();
  for (const h of ['Público', 'Leads', 'Agend.', 'Orçam.', 'Compar.', 'Vendas', 'Conv.']) {
    const th = document.createElement('th');
    th.textContent = h;
    head.appendChild(th);
  }
  for (const [pub, p] of entries) {
    const row = table.insertRow();
    for (const cell of [
      pub === '—' ? 'Não identif.' : `Público ${pub}`,
      p.leads, p.agendaram, p.orcamentos, p.compareceram, p.compraram,
      pct(p.compraram, p.leads),
    ]) {
      row.insertCell().textContent = cell;
    }
  }
  $('audiences').replaceChildren(table);
}

function renderConversations(items, filter) {
  const term = (filter || '').toLowerCase();
  const container = $('conversations');
  container.replaceChildren();

  let shown = 0;
  for (const item of items) {
    const a = item.analysis || {};
    const [statusLabel, statusClass] = STATUS_LABELS[a.status_funil] || ['?', 'neutral'];
    const haystack = `${item.chatName} ${statusLabel} publico ${a.publico || ''} ${a.resumo || ''}`.toLowerCase();
    if (term && !haystack.includes(term)) continue;
    shown++;

    const det = document.createElement('details');
    det.className = 'conv';

    const summary = document.createElement('summary');
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = item.chatName;
    summary.appendChild(name);
    if (a.publico) {
      const b = document.createElement('span');
      b.className = 'badge neutral';
      b.textContent = `P${a.publico}`;
      summary.appendChild(b);
    }
    const st = document.createElement('span');
    st.className = `badge ${statusClass}`;
    st.textContent = statusLabel;
    summary.appendChild(st);
    det.appendChild(summary);

    const body = document.createElement('div');
    body.className = 'body';
    const lines = [];
    if (a.resumo) lines.push(a.resumo);
    const flags = [];
    if (a.novo_lead) flags.push('lead novo');
    if (a.recebeu_orcamento) flags.push('orçamento enviado');
    if (a.agendou) flags.push(`agendou${a.data_agendamento ? ` (${a.data_agendamento})` : ''}`);
    if (a.compareceu) flags.push('compareceu');
    if (a.comprou) flags.push(`comprou${typeof a.valor_negociado === 'number' ? ` (${fmtBRL(a.valor_negociado)})` : ''}`);
    if (a.motivo_perda) flags.push(`perda: ${a.motivo_perda}`);
    if (flags.length) lines.push(`Marcações: ${flags.join(' · ')}`);
    if (typeof a.qualidade_atendimento === 'number') lines.push(`Nota do atendimento: ${a.qualidade_atendimento}/10`);
    if (Array.isArray(a.pontos_melhoria) && a.pontos_melhoria.length) {
      lines.push(`Melhorias: ${a.pontos_melhoria.join('; ')}`);
    }
    lines.push(`Mensagens: ${item.messageCount} · Áudios: ${item.audioCount} (${item.transcribedCount} transcritos) · Analisada em ${new Date(item.analyzedAt).toLocaleString('pt-BR')}`);
    body.innerText = lines.join('\n');
    det.appendChild(body);

    container.appendChild(det);
  }

  $('conv-count').textContent = `(${shown})`;
}

let cachedItems = [];

async function render() {
  cachedItems = await getResults();
  const agg = aggregate(cachedItems);
  renderMetrics(agg);
  renderFunnel(agg);
  renderAudiences(agg);
  renderConversations(cachedItems, $('filter').value);
}

$('filter').addEventListener('input', () => renderConversations(cachedItems, $('filter').value));

// ---------------------------------------------------------------
// Export CSV e limpeza
// ---------------------------------------------------------------

function csvEscape(v) {
  const s = v == null ? '' : String(v);
  return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

$('btn-export').addEventListener('click', async () => {
  const items = await getResults();
  const header = ['conversa', 'publico', 'novo_lead', 'agendou', 'agendou_no_periodo', 'data_agendamento',
    'recebeu_orcamento', 'compareceu', 'comprou', 'valor_negociado', 'status_funil', 'motivo_perda',
    'qualidade_atendimento', 'resumo', 'mensagens', 'audios', 'audios_transcritos', 'analisada_em'];
  const rows = items.map((item) => {
    const a = item.analysis || {};
    return [item.chatName, a.publico, a.novo_lead, a.agendou, a.agendou_no_periodo, a.data_agendamento,
      a.recebeu_orcamento, a.compareceu, a.comprou, a.valor_negociado, a.status_funil, a.motivo_perda,
      a.qualidade_atendimento, a.resumo, item.messageCount, item.audioCount, item.transcribedCount,
      new Date(item.analyzedAt).toLocaleString('pt-BR')].map(csvEscape).join(';');
  });
  const csv = '\ufeff' + [header.join(';'), ...rows].join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `whatsapp-analytics-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
});

$('btn-clear').addEventListener('click', async () => {
  if (!confirm('Apagar todos os resultados de análise salvos?')) return;
  await chrome.runtime.sendMessage({ type: 'CLEAR_RESULTS' });
  render();
});

$('btn-options').addEventListener('click', () => chrome.runtime.openOptionsPage());

render();
