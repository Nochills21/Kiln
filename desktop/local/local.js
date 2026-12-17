'use strict';

// Must match SYSTEM in training/kiln_sft/train_sft.py (a test checks this).
const SYSTEM =
  "You are Kiln, a local assistant that helps people build websites and apps. " +
  "Answer clearly and concretely. If you don't know something, say so instead of guessing.";

const log = document.getElementById('log');
const form = document.getElementById('form');
const input = document.getElementById('input');
const send = document.getElementById('send');
const statusEl = document.getElementById('status');
const history = [];

function bubble(role, text) {
  const el = document.createElement('div');
  el.className = `msg ${role}`;
  el.textContent = text;
  log.appendChild(el);
  log.scrollTop = log.scrollHeight;
  return el;
}

function showSources(sources) {
  const list = document.createElement('div');
  list.className = 'sources';
  list.append('Looked up: ');
  sources.forEach((source, i) => {
    const link = document.createElement('a');
    link.href = source.url; // opens in the browser; the page itself never navigates
    link.textContent = `[${source.n}] ${source.source}: ${source.title}`;
    link.title = `${source.licence}`;
    if (i) list.append(' · ');
    list.append(link);
  });
  log.appendChild(list);
  log.scrollTop = log.scrollHeight;
}

function setStatus(text, kind) {
  statusEl.textContent = text;
  statusEl.className = `status ${kind || ''}`;
}

async function refresh() {
  const status = await window.kilnLocal.status();
  if (status.ready) {
    const docs = status.docs ? ` · ${status.docs.toLocaleString()} docs passages` : '';
    setStatus(`Running on this computer: ${status.modelName}${docs}`, 'ready');
    input.disabled = false;
    send.disabled = false;
    input.focus();
  } else if (status.error) {
    setStatus(status.error, 'error');
  } else {
    setStatus('Starting the model…');
    setTimeout(refresh, 500);
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  send.disabled = true;
  history.push({ role: 'user', content: text });
  bubble('user', text);
  const reply = bubble('assistant', '');
  try {
    const { text: full, sources } = await window.kilnLocal.chat(
      [{ role: 'system', content: SYSTEM }, ...history.slice(-12)],
      (piece) => {
        reply.textContent += piece;
        log.scrollTop = log.scrollHeight;
      },
    );
    history.push({ role: 'assistant', content: full });
    if (sources?.length) showSources(sources);
  } catch (error) {
    reply.textContent = `Error: ${error.message || error}`;
  } finally {
    send.disabled = false;
    input.focus();
  }
});

input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    form.requestSubmit();
  }
});

document.getElementById('online').addEventListener('click', () => window.kilnLocal.openOnline());
refresh();
