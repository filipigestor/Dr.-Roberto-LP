// Service worker — orquestra transcrição de áudios (OpenAI Whisper) e
// análise das conversas com IA (Claude API por padrão; OpenAI opcional).
// Resultados ficam em chrome.storage.local, lidos pelo painel.

'use strict';

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

const DEFAULT_CONFIG = {
  anthropicApiKey: '',
  openaiApiKey: '',
  analysisProvider: 'anthropic', // 'anthropic' | 'openai'
  anthropicModel: 'claude-opus-5',
  openaiModel: 'gpt-4o',
  transcriptionModel: 'gpt-4o-mini-transcribe',
  businessContext: '',
  audienceLabels: { 1: '', 2: '', 3: '', 4: '', 5: '' },
};

async function getConfig() {
  const stored = await chrome.storage.sync.get('config');
  return { ...DEFAULT_CONFIG, ...(stored.config || {}) };
}

// ---------------------------------------------------------------
// Transcrição de áudio (OpenAI)
// ---------------------------------------------------------------

function base64ToBlob(base64, mimeType) {
  const bytes = atob(base64);
  const arr = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
  return new Blob([arr], { type: mimeType });
}

async function transcribeAudio(base64, mimeType, config) {
  if (!config.openaiApiKey) {
    return { ok: false, error: 'Chave da OpenAI não configurada (necessária para transcrever áudios).' };
  }

  const ext = (mimeType || '').includes('mp4') ? 'mp4'
    : (mimeType || '').includes('mpeg') ? 'mp3'
    : 'ogg';

  const form = new FormData();
  form.append('file', base64ToBlob(base64, mimeType || 'audio/ogg'), `audio.${ext}`);
  form.append('model', config.transcriptionModel || 'gpt-4o-mini-transcribe');
  form.append('language', 'pt');

  const resp = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.openaiApiKey}` },
    body: form,
  });

  if (!resp.ok) {
    const body = await resp.text().catch(() => '');
    // whisper-1 como plano B se o modelo configurado não estiver disponível
    if (resp.status === 404 && (config.transcriptionModel || '') !== 'whisper-1') {
      return transcribeAudio(base64, mimeType, { ...config, transcriptionModel: 'whisper-1' });
    }
    return { ok: false, error: `Transcrição falhou (HTTP ${resp.status}): ${body.slice(0, 300)}` };
  }

  const data = await resp.json();
  return { ok: true, text: (data.text || '').trim() };
}

// ---------------------------------------------------------------
// Análise da conversa com IA
// ---------------------------------------------------------------

const ANALYSIS_SCHEMA_DESCRIPTION = `{
  "publico": "1" | "2" | "3" | "4" | "5" | null,          // número do público segmentado, identificado na 1ª mensagem automática do lead; null se não identificável
  "novo_lead": true | false,                              // a conversa começou dentro do período analisado (lead novo que "chegou no dia")
  "agendou": true | false,                                // o cliente confirmou um agendamento nesta conversa
  "agendou_no_periodo": true | false,                     // o agendamento foi confirmado dentro do período analisado
  "data_agendamento": "DD/MM/AAAA" | null,                // data combinada do agendamento, se mencionada
  "recebeu_orcamento": true | false,                      // o atendimento enviou valores/orçamento ao cliente
  "compareceu": true | false,                             // há evidência de que o cliente compareceu à consulta/visita
  "comprou": true | false,                                // há evidência de compra/fechamento/pagamento
  "valor_negociado": 1234.56 | null,                      // valor em reais mencionado como fechado/orçado, se houver
  "status_funil": "sem_resposta" | "em_conversa" | "orcamento_enviado" | "agendado" | "compareceu" | "vendido" | "perdido",
  "motivo_perda": "texto curto" | null,                   // se perdido: preço, sumiu, distância, concorrente, etc.
  "qualidade_atendimento": 0-10,                          // nota do atendimento humano/robô: rapidez, condução, contorno de objeções, chamada para ação
  "pontos_melhoria": ["texto curto", ...],                // até 3 pontos objetivos de melhoria do atendimento
  "resumo": "resumo objetivo da conversa em até 2 frases"
}`;

function buildSystemPrompt(config) {
  const labels = Object.entries(config.audienceLabels || {})
    .filter(([, v]) => v)
    .map(([k, v]) => `  - Público ${k}: ${v}`)
    .join('\n');

  return [
    'Você é um analista de atendimento comercial via WhatsApp. Sua tarefa é ler a transcrição completa de UMA conversa entre a empresa (mensagens marcadas como ATENDENTE) e um cliente (mensagens marcadas como CLIENTE) e classificar o atendimento em métricas objetivas.',
    '',
    'Contexto: os anúncios de tráfego pago da empresa são segmentados por mensagem automática — a primeira mensagem do lead costuma conter um número (1, 2, 3, 4 ou 5) que identifica o público do anúncio de origem. Identifique esse número quando presente.',
    labels ? `Legenda dos públicos:\n${labels}` : '',
    config.businessContext ? `\nContexto do negócio (fornecido pelo gestor):\n${config.businessContext}` : '',
    '',
    'Regras:',
    '- Baseie-se apenas em evidências da conversa; não invente. Na dúvida entre true/false, use false.',
    '- "agendou" exige confirmação explícita de dia/horário aceito pelo cliente.',
    '- "comprou" exige evidência de fechamento (pagamento, confirmação de compra, "fechado", comprovante etc.).',
    '- Mensagens "[áudio]: ..." são transcrições automáticas de áudios; trate como fala normal.',
    '- Responda SOMENTE com um objeto JSON válido, sem markdown, sem cercas de código e sem texto adicional, exatamente com estes campos:',
    ANALYSIS_SCHEMA_DESCRIPTION,
  ].filter(Boolean).join('\n');
}

function buildTranscriptText(conversation) {
  const lines = [];
  for (const m of conversation.messages) {
    const who = m.direction === 'out' ? 'ATENDENTE' : 'CLIENTE';
    const when = m.dateStr ? `[${m.dateStr} ${m.timeStr || ''}]`.trim() : '[sem data]';
    let body = m.text || '';
    if (m.transcription) body = `[áudio]: ${m.transcription}`;
    else if (m.isAudio && !body) body = '[áudio sem transcrição]';
    if (!body) continue;
    lines.push(`${when} ${who}: ${body}`);
  }
  return lines.join('\n');
}

function parseJsonLoose(text) {
  let t = (text || '').trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start >= 0 && end > start) t = t.slice(start, end + 1);
  return JSON.parse(t);
}

async function analyzeWithAnthropic(systemPrompt, transcript, config) {
  const periodNote = 'Período analisado (para "novo_lead" e "agendou_no_periodo"): as mensagens abaixo já estão filtradas pelo período escolhido pelo gestor.';

  const resp = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': config.anthropicApiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: config.anthropicModel || 'claude-opus-5',
      max_tokens: 4096,
      system: [
        { type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } },
      ],
      messages: [
        { role: 'user', content: `${periodNote}\n\nCONVERSA:\n${transcript}` },
      ],
    }),
  });

  if (!resp.ok) {
    const body = await resp.text().catch(() => '');
    throw new Error(`Claude API falhou (HTTP ${resp.status}): ${body.slice(0, 300)}`);
  }

  const data = await resp.json();
  if (data.stop_reason === 'refusal') {
    throw new Error('A análise foi recusada pelo modelo para esta conversa.');
  }
  const text = (data.content || [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n');
  return parseJsonLoose(text);
}

async function analyzeWithOpenAI(systemPrompt, transcript, config) {
  const resp = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.openaiApiKey}`,
    },
    body: JSON.stringify({
      model: config.openaiModel || 'gpt-4o',
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `CONVERSA:\n${transcript}` },
      ],
    }),
  });

  if (!resp.ok) {
    const body = await resp.text().catch(() => '');
    throw new Error(`OpenAI API falhou (HTTP ${resp.status}): ${body.slice(0, 300)}`);
  }

  const data = await resp.json();
  return parseJsonLoose(data.choices[0].message.content);
}

// Detecção determinística do público: procura um número isolado de 1 a 5 na
// primeira mensagem recebida do cliente (a mensagem automática do anúncio).
function detectAudienceByRegex(conversation) {
  const firstInbound = conversation.messages.find((m) => m.direction === 'in' && m.text);
  if (!firstInbound) return null;
  const m = firstInbound.text.match(/(?:^|\D)([1-5])(?:\D|$)/);
  return m ? m[1] : null;
}

function hashString(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

// ---------------------------------------------------------------
// Pipeline por conversa
// ---------------------------------------------------------------

async function processConversation(conversation) {
  const config = await getConfig();

  const provider = config.analysisProvider || 'anthropic';
  if (provider === 'anthropic' && !config.anthropicApiKey) {
    throw new Error('Chave da Claude API não configurada. Abra as opções da extensão.');
  }
  if (provider === 'openai' && !config.openaiApiKey) {
    throw new Error('Chave da OpenAI não configurada. Abra as opções da extensão.');
  }

  // 1) Transcreve os áudios capturados
  let audioCount = 0;
  let transcribedCount = 0;
  for (const m of conversation.messages) {
    if (m.audioBase64) {
      audioCount++;
      const result = await transcribeAudio(m.audioBase64, m.audioMimeType, config);
      if (result.ok && result.text) {
        m.transcription = result.text;
        transcribedCount++;
      } else {
        m.text = m.text || '[áudio não transcrito]';
        console.warn('[KeS Analytics]', result.error);
      }
      delete m.audioBase64; // não persistir o binário
      delete m.audioMimeType;
    } else if (m.isAudio) {
      audioCount++;
    }
  }

  // 2) Monta a transcrição e reaproveita análise anterior se nada mudou
  const transcript = buildTranscriptText(conversation);
  if (!transcript.trim()) throw new Error('Conversa sem conteúdo analisável no período.');

  const contentHash = hashString(transcript);
  const stored = await chrome.storage.local.get('results');
  const results = stored.results || {};
  const previous = results[conversation.chatId];
  if (previous && previous.contentHash === contentHash && previous.analysis) {
    return { ok: true, cached: true };
  }

  // 3) Análise com IA
  const systemPrompt = buildSystemPrompt(config);
  const analysis = provider === 'openai'
    ? await analyzeWithOpenAI(systemPrompt, transcript, config)
    : await analyzeWithAnthropic(systemPrompt, transcript, config);

  // Público por regex tem precedência quando a IA não identificou
  if (!analysis.publico) {
    analysis.publico = detectAudienceByRegex(conversation);
  }

  // 4) Persiste
  results[conversation.chatId] = {
    chatId: conversation.chatId,
    chatName: conversation.chatName,
    analyzedAt: Date.now(),
    period: conversation.period,
    contentHash,
    messageCount: conversation.messages.length,
    audioCount,
    transcribedCount,
    transcript: transcript.slice(0, 20000),
    analysis,
  };
  await chrome.storage.local.set({ results });

  return { ok: true, cached: false };
}

// ---------------------------------------------------------------
// Mensageria
// ---------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'PROCESS_CONVERSATION') {
    processConversation(msg.conversation)
      .then((r) => sendResponse(r))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true; // resposta assíncrona
  }

  if (msg.type === 'CLEAR_RESULTS') {
    chrome.storage.local.remove('results').then(() => sendResponse({ ok: true }));
    return true;
  }

  return false;
});
