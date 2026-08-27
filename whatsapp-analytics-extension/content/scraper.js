// Content script — roda dentro do WhatsApp Web.
// Responsável por: listar conversas, abrir cada uma, extrair mensagens
// (texto + metadados) e capturar os áudios como base64 para transcrição.
//
// O DOM do WhatsApp Web muda com frequência. Todos os seletores ficam
// centralizados em SELECTORS, cada um com uma lista de alternativas
// tentadas em ordem — para atualizar após uma mudança do WhatsApp,
// basta acrescentar o seletor novo no início da lista correspondente.

(() => {
  'use strict';

  if (window.__kesWaAnalyticsLoaded) return;
  window.__kesWaAnalyticsLoaded = true;

  const SELECTORS = {
    chatList: ['#pane-side'],
    chatListItem: [
      '#pane-side [role="listitem"]',
      '#pane-side div[aria-label] > div > div[tabindex]',
    ],
    chatListItemTitle: [
      'span[title]',
    ],
    mainPanel: ['#main'],
    conversationHeaderTitle: [
      '#main header span[title]',
      '#main header ._amig span',
    ],
    messageRow: [
      '#main div.message-in, #main div.message-out',
      '#main [data-id][class*="message"]',
    ],
    messageText: [
      'span.selectable-text',
      '.copyable-text span.selectable-text',
    ],
    copyableText: ['.copyable-text[data-pre-plain-text]'],
    audioIndicator: [
      '[data-icon="audio-play"]',
      '[data-icon="ptt-status"]',
      'button[aria-label*="eproduzir"]',
      'button[aria-label*="lay voice"]',
      'audio',
    ],
    audioPlayButton: [
      '[data-icon="audio-play"]',
      'button[aria-label*="eproduzir"]',
      'button[aria-label*="lay voice"]',
    ],
    audioPauseButton: [
      '[data-icon="audio-pause"]',
      'button[aria-label*="ausar"]',
      'button[aria-label*="ause"]',
    ],
    scrollContainer: [
      '#main [data-testid="conversation-panel-messages"]',
      '#main .copyable-area > div > div',
      '#main div[tabindex="0"][role="application"]',
    ],
    loadMoreButton: [
      '#main button[title*="anteriores"]',
      '#main button[title*="earlier"]',
    ],
  };

  function $(key, root = document) {
    for (const sel of SELECTORS[key]) {
      const el = root.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function $all(key, root = document) {
    for (const sel of SELECTORS[key]) {
      const els = root.querySelectorAll(sel);
      if (els.length) return Array.from(els);
    }
    return [];
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  let abortRequested = false;

  // ---------------------------------------------------------------
  // Extração de mensagens
  // ---------------------------------------------------------------

  // data-pre-plain-text tem o formato "[14:32, 27/08/2026] Nome: "
  function parsePrePlainText(raw) {
    const m = raw && raw.match(/\[(\d{1,2}):(\d{2})(?::\d{2})?,?\s+(\d{1,2})\/(\d{1,2})\/(\d{4})\]\s*(.*?):\s*$/);
    if (!m) return null;
    const [, hh, min, dd, mm, yyyy, author] = m;
    return {
      timestamp: new Date(+yyyy, +mm - 1, +dd, +hh, +min).getTime(),
      dateStr: `${dd.padStart(2, '0')}/${mm.padStart(2, '0')}/${yyyy}`,
      timeStr: `${hh.padStart(2, '0')}:${min}`,
      author: author.trim(),
    };
  }

  function extractMessageFromRow(row, index) {
    const direction = row.classList.contains('message-out') || row.querySelector('.message-out')
      ? 'out'
      : 'in';

    const copyable = $('copyableText', row);
    const meta = copyable ? parsePrePlainText(copyable.getAttribute('data-pre-plain-text')) : null;

    const isAudio = !!$('audioIndicator', row);

    let text = '';
    const textEl = $('messageText', row);
    if (textEl) text = textEl.innerText.trim();

    if (!text && !isAudio) {
      // Mídia sem legenda (imagem, figurinha, documento…)
      const img = row.querySelector('img[src^="blob:"], img[src^="data:"]');
      const doc = row.querySelector('[data-icon="document"], [data-icon="audio-file"]');
      if (img) text = '[imagem/mídia]';
      else if (doc) text = '[documento]';
    }

    return {
      index,
      direction,
      text,
      isAudio,
      timestamp: meta ? meta.timestamp : null,
      dateStr: meta ? meta.dateStr : null,
      timeStr: meta ? meta.timeStr : null,
      author: meta ? meta.author : null,
    };
  }

  // Preenche timestamps ausentes (mensagens de mídia/áudio às vezes não têm
  // data-pre-plain-text) herdando o da mensagem vizinha mais próxima.
  function fillTimestamps(messages) {
    let last = null;
    for (const msg of messages) {
      if (msg.timestamp) last = msg;
      else if (last) {
        msg.timestamp = last.timestamp;
        msg.dateStr = last.dateStr;
        msg.timeStr = last.timeStr;
      }
    }
    let next = null;
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      if (msg.dateStr) next = msg;
      else if (next) {
        msg.timestamp = next.timestamp;
        msg.dateStr = next.dateStr;
        msg.timeStr = next.timeStr;
      }
    }
    return messages;
  }

  // ---------------------------------------------------------------
  // Captura de áudio
  // ---------------------------------------------------------------

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const dataUrl = reader.result;
        resolve(dataUrl.substring(dataUrl.indexOf(',') + 1));
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  // O WhatsApp só carrega o áudio (elemento <audio src="blob:...">) quando
  // o usuário dá play. Estratégia: silenciar, dar play, esperar o blob
  // aparecer, pausar e buscar o blob.
  async function captureAudioFromRow(row) {
    try {
      let audioEl = row.querySelector('audio[src^="blob:"]');

      if (!audioEl) {
        const playBtn = $('audioPlayButton', row);
        if (!playBtn) return null;

        const clickable = playBtn.closest('button') || playBtn;
        clickable.click();

        for (let i = 0; i < 40 && !audioEl; i++) {
          await sleep(250);
          audioEl = row.querySelector('audio[src^="blob:"]') ||
            document.querySelector('audio[src^="blob:"]');
          if (audioEl) audioEl.muted = true;
        }

        // Pausa imediatamente — só precisamos do blob carregado.
        const pauseBtn = $('audioPauseButton', row);
        if (pauseBtn) (pauseBtn.closest('button') || pauseBtn).click();
        if (audioEl) {
          try { audioEl.pause(); } catch (_) { /* elemento pode ter sumido */ }
        }
      }

      if (!audioEl || !audioEl.src) return null;

      const resp = await fetch(audioEl.src);
      const blob = await resp.blob();
      if (!blob.size) return null;

      return {
        base64: await blobToBase64(blob),
        mimeType: blob.type || 'audio/ogg',
      };
    } catch (err) {
      console.warn('[KeS Analytics] Falha ao capturar áudio:', err);
      return null;
    }
  }

  // ---------------------------------------------------------------
  // Navegação: histórico e lista de conversas
  // ---------------------------------------------------------------

  async function loadHistoryUntil(sinceTimestamp, maxScrolls = 30) {
    const container = $('scrollContainer') || $('mainPanel');
    if (!container) return;

    for (let i = 0; i < maxScrolls; i++) {
      if (abortRequested) return;

      const rows = $all('messageRow');
      const first = rows.find((r) => {
        const c = $('copyableText', r);
        const meta = c && parsePrePlainText(c.getAttribute('data-pre-plain-text'));
        return meta && meta.timestamp;
      });
      if (first) {
        const meta = parsePrePlainText($('copyableText', first).getAttribute('data-pre-plain-text'));
        if (meta.timestamp <= sinceTimestamp) return;
      }

      const loadMore = $('loadMoreButton');
      if (loadMore) loadMore.click();

      const before = rows.length;
      container.scrollTop = 0;
      await sleep(900);
      const after = $all('messageRow').length;
      if (after === before && !loadMore) {
        // Nada novo carregou — chegamos ao início disponível do histórico.
        await sleep(600);
        if ($all('messageRow').length === after) return;
      }
    }
  }

  async function openChatByIndex(itemEl) {
    itemEl.scrollIntoView({ block: 'center' });
    await sleep(200);
    const clickTarget = itemEl.querySelector('div[tabindex], div[role="button"]') || itemEl;
    clickTarget.click();
    await sleep(1200);
    return !!$('mainPanel');
  }

  function currentChatName() {
    const el = $('conversationHeaderTitle');
    return el ? (el.getAttribute('title') || el.innerText).trim() : 'Conversa sem nome';
  }

  async function collectChatListItems(maxChats) {
    const pane = $('chatList');
    if (!pane) throw new Error('Lista de conversas não encontrada. O WhatsApp Web está aberto e carregado?');

    const seen = new Map(); // título -> elemento
    let stagnant = 0;

    while (seen.size < maxChats && stagnant < 5) {
      if (abortRequested) break;
      const before = seen.size;
      for (const item of $all('chatListItem')) {
        const titleEl = $('chatListItemTitle', item);
        const title = titleEl && titleEl.getAttribute('title');
        if (title && !seen.has(title)) seen.set(title, item);
        if (seen.size >= maxChats) break;
      }
      if (seen.size === before) stagnant++; else stagnant = 0;
      pane.scrollTop += pane.clientHeight;
      await sleep(500);
    }
    pane.scrollTop = 0;
    await sleep(300);
    return Array.from(seen.keys());
  }

  async function openChatByTitle(title) {
    const pane = $('chatList');
    for (let attempt = 0; attempt < 20; attempt++) {
      if (abortRequested) return false;
      for (const item of $all('chatListItem')) {
        const titleEl = $('chatListItemTitle', item);
        if (titleEl && titleEl.getAttribute('title') === title) {
          return openChatByIndex(item);
        }
      }
      pane.scrollTop += pane.clientHeight;
      await sleep(400);
    }
    return false;
  }

  // ---------------------------------------------------------------
  // Fluxo principal de varredura
  // ---------------------------------------------------------------

  function report(progress) {
    chrome.runtime.sendMessage({ type: 'SCAN_PROGRESS', ...progress }).catch(() => {});
  }

  async function scanConversations({ sinceTimestamp, untilTimestamp, maxChats, captureAudio }) {
    abortRequested = false;
    const chatTitles = await collectChatListItems(maxChats);
    report({ stage: 'lista', total: chatTitles.length, done: 0, detail: `${chatTitles.length} conversas encontradas` });

    let processed = 0;
    for (const title of chatTitles) {
      if (abortRequested) break;
      processed++;

      try {
        report({ stage: 'abrindo', total: chatTitles.length, done: processed - 1, detail: title });
        const opened = await openChatByTitle(title);
        if (!opened) continue;

        await loadHistoryUntil(sinceTimestamp);

        const rows = $all('messageRow');
        let messages = fillTimestamps(rows.map((r, i) => extractMessageFromRow(r, i)));

        // Filtra pelo período pedido (mantém mensagens sem timestamp que
        // estejam entre mensagens do período).
        messages = messages.filter((m) =>
          m.timestamp == null || (m.timestamp >= sinceTimestamp && m.timestamp <= untilTimestamp));

        const hasContent = messages.some((m) => m.text || m.isAudio);
        if (!hasContent) {
          report({ stage: 'pulada', total: chatTitles.length, done: processed, detail: `${title}: sem mensagens no período` });
          continue;
        }

        // Captura de áudios do período
        if (captureAudio) {
          const audioRows = rows.filter((r) => $('audioIndicator', r));
          for (const row of audioRows) {
            if (abortRequested) break;
            const rowIndex = rows.indexOf(row);
            const msg = messages.find((m) => m.index === rowIndex);
            if (!msg) continue; // áudio fora do período
            report({ stage: 'audio', total: chatTitles.length, done: processed - 1, detail: `${title}: capturando áudio…` });
            const audio = await captureAudioFromRow(row);
            if (audio) {
              msg.audioBase64 = audio.base64;
              msg.audioMimeType = audio.mimeType;
            } else {
              msg.text = msg.text || '[áudio não capturado]';
            }
          }
        }

        report({ stage: 'analisando', total: chatTitles.length, done: processed - 1, detail: `${title}: transcrevendo e analisando com IA…` });

        const result = await chrome.runtime.sendMessage({
          type: 'PROCESS_CONVERSATION',
          conversation: {
            chatId: title,
            chatName: currentChatName() || title,
            messages: messages.map(({ index, ...m }) => m),
            period: { since: sinceTimestamp, until: untilTimestamp },
          },
        });

        report({
          stage: result && result.ok ? 'concluida' : 'erro',
          total: chatTitles.length,
          done: processed,
          detail: result && result.ok
            ? `${title}: análise concluída`
            : `${title}: ${(result && result.error) || 'erro na análise'}`,
        });
      } catch (err) {
        console.error('[KeS Analytics] Erro na conversa', title, err);
        report({ stage: 'erro', total: chatTitles.length, done: processed, detail: `${title}: ${err.message}` });
      }
    }

    report({ stage: abortRequested ? 'abortado' : 'fim', total: chatTitles.length, done: processed, detail: abortRequested ? 'Análise interrompida' : 'Análise concluída' });
  }

  // ---------------------------------------------------------------
  // Mensageria com painel / service worker
  // ---------------------------------------------------------------

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'PING') {
      sendResponse({ ok: true, loaded: !!$('chatList') });
      return false;
    }
    if (msg.type === 'START_SCAN') {
      scanConversations(msg.options).catch((err) => {
        report({ stage: 'erro', total: 0, done: 0, detail: err.message });
      });
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === 'ABORT_SCAN') {
      abortRequested = true;
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  console.info('[KeS Analytics] Content script carregado.');
})();
