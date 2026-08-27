'use strict';

const FIELDS = ['anthropicApiKey', 'openaiApiKey', 'analysisProvider', 'anthropicModel', 'openaiModel', 'transcriptionModel', 'businessContext'];

const DEFAULTS = {
  analysisProvider: 'anthropic',
  anthropicModel: 'claude-opus-5',
  openaiModel: 'gpt-4o',
  transcriptionModel: 'gpt-4o-mini-transcribe',
};

async function load() {
  const stored = await chrome.storage.sync.get('config');
  const config = { ...DEFAULTS, ...(stored.config || {}) };
  for (const f of FIELDS) {
    document.getElementById(f).value = config[f] || '';
  }
  const labels = config.audienceLabels || {};
  for (let i = 1; i <= 5; i++) {
    document.getElementById(`aud${i}`).value = labels[i] || '';
  }
}

async function save() {
  const config = {};
  for (const f of FIELDS) {
    config[f] = document.getElementById(f).value.trim();
  }
  config.audienceLabels = {};
  for (let i = 1; i <= 5; i++) {
    config.audienceLabels[i] = document.getElementById(`aud${i}`).value.trim();
  }
  await chrome.storage.sync.set({ config });
  const saved = document.getElementById('saved');
  saved.textContent = 'Salvo ✔';
  setTimeout(() => { saved.textContent = ''; }, 2500);
}

document.getElementById('save').addEventListener('click', save);
load();
