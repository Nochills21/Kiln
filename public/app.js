/* Kiln — client. Personas and chats live in localStorage; replies stream from
   the local Kiln runtime (Qwen3-14B-Base, adapted by Kiln). Kiln has a maker's
   temperament: direct, warm, and honest about limits. It chats, writes, and
   builds websites and small apps. There is no hosted model fallback: when the
   local runtime is not running the app says so. */

import {
  clearLearned,
  forgetLearned,
  learnFromExchange,
  looksLikeIdeaRequest,
  redactLearned,
  redactSecrets,
  stripCitationMarkers,
  suggestionPhrase,
} from './learning.js';
import {
  accountStorageKey,
  clearStoredState,
  migrateLegacyGuest,
  readStoredState,
  writeStoredState,
} from './account-storage.js';
import {
  extractExplicitMemory,
  formatMemoryRecall,
  isMemoryQuery,
  loadDeviceMemories,
  memoryDocs,
  rememberMemory,
  rememberResearch,
  retrieveMemories,
} from './device-memory.js';
import { researchLesson } from './research-learning.js';
import { researchAppliesTo, researchLabel, researchScope } from './research-scope.js';
import { bindSuggestionPicking } from './suggestion-picking.js';
import { describeAnswer } from './answer-details.js';

const $ = (selector, root = document) => root.querySelector(selector);
let storageKey = accountStorageKey(null);
let storageAccount = 'guest';

const SUGGESTIONS = [
  'Build a task app called TaskNest with add, complete and delete.',
  'Build a landing page for a coffee shop called Ember Roast, with sections for our menu and opening hours.',
  'Build an inventory tracker with item, quantity and price.',
  'Make a portfolio site for a wedding photographer named Ana Ruiz.',
  'How do I center a div?',
];

const MODE_LABELS = {
  recalled: 'recalled',
  unknown: 'not trained',
  combined: 'combined',
  built: 'built',
  explained: 'explained',
  computed: 'calculated',
  clarify: 'needs detail',
  researched: 'web research',
  fallback: 'local CPU fallback',
  'local-model': 'local model',
  memory: 'remembered',
};

const AUTH_ERRORS = {
  denied: 'Google sign-in was cancelled.',
  state: 'Sign-in could not be verified. Try again.',
  exchange: 'Google sign-in could not be completed. Try again.',
  profile: 'Google did not return a profile. Try again.',
  unverified: 'That Google account has an unverified email address.',
  not_configured: 'Google sign-in is not configured on this deployment.',
};

const state = {
  models: [],
  activeId: null,
  convos: {},
  history: [],
  status: null,
  model: null,
  streaming: false,
  researchMode: false,
  error: '',
  knowledge: null,
  memories: null,
  memoryTotal: 0,
  memoryQuery: '',
  memoryLoading: false,
  memoryError: '',
  selectedMemory: null,
  inspectWhy: null,
  auth: { configured: false, missing: [], user: null, owner: false, ownerConfigured: false, claimConfigured: false, loaded: false, offline: false },
  // Shared learning is opt-in per account and only visible when D1 is bound.
  sharedLearning: { available: false, optedIn: false, loaded: false },
  sharedQueue: null,
  sharedQueueLoading: false,
  sharedBusy: false,
  accountOpen: false,
  sitesOpen: false,
  sites: null,
  clearHistoryConfirm: false,
  locked: true,
  editingChat: null,
  editIndex: null,
  mode: 'chat',
  voiceReplies: false,
  audio: { loaded: false, available: false, stt: false, tts: false, message: '' },
  speaking: { index: null, playing: false, audio: null, url: null },
  recording: null,
};

let abort = null;
const RESEARCH_TIMEOUT_MS = 55_000;
let saveTimer = 0;
let savedTimer = 0;
let toastTimer = 0;
let paintRequest = 0;
let paintIndex = -1;
let memorySearchTimer = 0;
let memoryRequest = 0;

const uid = () => Math.random().toString(36).slice(2, 10);
const esc = (value) =>
  String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]);

const active = () => state.models.find((model) => model.id === state.activeId) || state.models[0];
const convo = (id) => (state.convos[id] ||= { messages: [] });
const deviceMemories = () => loadDeviceMemories(localStorage, state.auth.user);

/* ── Storage ─────────────────────────────────────────────── */

function newModel(name) {
  return { id: uid(), name, instructions: '', examples: [] };
}

function seed() {
  const mine = newModel('My Model');
  mine.instructions =
    'You are a direct, warm assistant for product and engineering questions. Plain English, no filler.';

  const editor = newModel('Copy editor');
  editor.instructions = 'You are a copy editor. Cut hype and keep the facts. Copywriting and short rewrites.';
  editor.examples = [
    {
      id: uid(),
      user: 'Rewrite this: "We are excited to announce our new platform."',
      assistant: 'Our new platform is live.',
    },
    {
      id: uid(),
      user: 'Make this warmer: "Send the file by Friday."',
      assistant: 'Could you send the file over by Friday?',
    },
  ];

  state.models = [mine, editor];
  state.activeId = mine.id;
  state.convos = { [mine.id]: { messages: [] }, [editor.id]: { messages: [] } };
  state.history = [];
  persistNow();
}

function load() {
  try {
    const saved = readStoredState(localStorage, storageKey);
    if (saved?.models?.length) {
      state.models = saved.models.map((model) => ({ ...newModel('Untitled model'), ...model }));
      state.convos = saved.convos || {};
      state.history = Array.isArray(saved.history)
        ? saved.history.filter(
            (chat) =>
              chat &&
              typeof chat.id === 'string' &&
              typeof chat.modelId === 'string' &&
              Array.isArray(chat.messages),
          )
        : [];
      state.activeId = state.models.some((model) => model.id === saved.activeId)
        ? saved.activeId
        : state.models[0].id;
      for (const model of state.models) convo(model.id);
      // Learned data saved before a redaction pattern existed is cleaned here.
      const scrubbed = state.models.map(redactLearned);
      if (scrubbed.some((model, index) => model !== state.models[index])) {
        state.models = scrubbed;
        persistNow();
      }
      // A guest bucket may have come from the pre-account kiln.v1 key. Copy it
      // forward once so later loads and sign-outs read the namespaced key; the
      // old key stays untouched as a backup.
      if (storageKey === accountStorageKey(null)) migrateLegacyGuest(localStorage);
      return;
    }
  } catch {
    /* storage blocked or corrupted: start fresh in memory */
  }
  seed();
}

function persistNow() {
  try {
    writeStoredState(localStorage, storageKey, {
      account: storageAccount,
      models: state.models,
      convos: state.convos,
      history: state.history,
      activeId: state.activeId,
    });
  } catch {
    /* storage full or blocked: keep working in memory */
  }
}

/** Point storage at the signed-in account, or at the guest bucket. */
function setStorageAccount(user) {
  storageKey = accountStorageKey(user);
  storageAccount = user?.sub ? `acct:${user.sub}` : 'guest';
}

/** Flush the old account, then load the new account's device-local history. */
function switchAccount(user) {
  persistNow();
  clearTimeout(saveTimer);
  saveTimer = 0;
  setStorageAccount(user);
  load();
  closeTraining();
  closeInspector();
  renderAll();
}

function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    persistNow();
    flashSaved();
  }, 250);
}

function flashSaved() {
  const node = $('#saved');
  node.classList.add('is-shown');
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => node.classList.remove('is-shown'), 1400);
}

/* ── Device memory ──────────────────────────────────────── */

function renderDeviceMemorySummary() {
  const node = $('#deviceMemoryCount');
  if (!node) return;
  node.textContent = String(deviceMemories().length);
}

function answerFromMemory(reply, content) {
  reply.content = content;
  reply.mode = 'memory';
  reply.via = 'device-memory';
  reply.teacher = '';
  reply.teacherModel = '';
  reply.pending = false;
  state.streaming = false;
  state.error = '';
  abort = null;
  persistNow();
  renderTranscript();
  renderHistory();
  renderModels();
  renderError();
  updateSendButton();
  scrollToBottom();
  renderDeviceMemorySummary();
}

function saveResearchFinding(query, reply) {
  if (!reply || reply.via !== 'research' || !String(reply.content || '').trim()) return null;
  const result = rememberResearch(localStorage, state.auth.user, {
    query,
    answer: reply.content,
    references: reply.references,
  });
  if (!result.record) return result;
  renderDeviceMemorySummary();
  return result;
}

/**
 * A good research answer becomes a local lesson. The quality gate in
 * researchLesson keeps ledes, live-blog chrome, flattened tables and incomplete
 * how-tos out of the model's examples.
 */
function learnFromResearch(query, reply) {
  const model = active();
  if (!model) return false;
  const lesson = researchLesson({
    query,
    answer: reply.content,
    citations: reply.citations,
  });
  if (!lesson) return false;
  const next = learnFromExchange(model, { ...lesson, mode: 'researched' });
  if (next === model) return false;
  state.models = state.models.map((entry) => (entry.id === model.id ? next : entry));
  persistNow();
  if (document.body.classList.contains('train-open')) renderTraining();
  return true;
}

function recordResearch(query, reply) {
  const result = saveResearchFinding(query, reply);
  const learned = learnFromResearch(query, reply);
  if (learned && result?.record) toast('Research saved and learned locally.');
  else if (learned) toast('Research learned locally.');
  else if (result?.record) toast('Research saved to device memory.');
  return learned;
}

/* ── Markdown (escaped first, so model output can't inject HTML) ── */

function inline(raw, citations) {
  let text = esc(raw);
  // A citation marker in the prose is a link to the source shown below it.
  if (Array.isArray(citations) && citations.length) {
    text = text.replace(/\[(\d+)\](?!\()/g, (match, number) => {
      const citation = citations[Number(number) - 1];
      const url = safeSourceUrl(citation?.url);
      if (!url) return match;
      return `<a class="cite-link" href="${url}" target="_blank" rel="noreferrer noopener" title="${esc(citation.title || url)}">[${number}]</a>`;
    });
  }
  return text
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/(^|[\s(])_([^_\n]+)_/g, '$1<em>$2</em>');
}

function renderMarkdown(source, options = {}) {
  const citations = Array.isArray(options.citations) ? options.citations : [];
  const inlineText = (value) => inline(value, citations);
  const itemHtml = (body) => {
    const html = inlineText(body);
    if (!options.suggestions) return `<li>${html}</li>`;
    // The button shows the whole item; the click sends only its first clause.
    const ask = suggestionPhrase(body);
    if (!ask) return `<li>${html}</li>`;
    // A div, not a button: the item can contain a real citation link, and a
    // button may not contain interactive content without swallowing its click.
    return `<li><div class="suggestion" role="button" tabindex="0" data-suggest="${esc(ask)}" title="Ask Kiln to go deeper">${html}</div></li>`;
  };
  const lines = String(source).split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      i += 1;
      const code = [];
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        code.push(lines[i]);
        i += 1;
      }
      i += 1;
      out.push(`<div class="code-block"><div class="code-head"><span class="code-lang">${esc(lang || 'code')}</span><button type="button" class="tool-btn code-copy" data-copy-code="1" aria-label="Copy code">Copy code</button></div><pre><code${lang ? ` data-lang="${esc(lang)}"` : ''}>${esc(code.join('\n'))}</code></pre></div>`);
      continue;
    }

    const heading = trimmed.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length + 1;
      out.push(`<h${level}>${inlineText(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(itemHtml(lines[i].replace(/^\s*[-*]\s+/, '')));
        i += 1;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(itemHtml(lines[i].replace(/^\s*\d+\.\s+/, '')));
        i += 1;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    if (/^>\s?/.test(line)) {
      const quoted = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoted.push(inlineText(lines[i].replace(/^>\s?/, '')));
        i += 1;
      }
      out.push(`<blockquote>${quoted.join('<br>')}</blockquote>`);
      continue;
    }

    const paragraph = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('```') &&
      !/^(#{1,3})\s+/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i])
    ) {
      paragraph.push(lines[i]);
      i += 1;
    }
    out.push(`<p>${paragraph.map(inlineText).join('<br>')}</p>`);
  }

  return out.join('');
}

/* ── Rendering ───────────────────────────────────────────── */

const modelName = () => state.model?.name || 'Kiln';
const modeLabel = (message) => {
  if (message.via === 'device-memory') return 'device memory';
  // A literature-only deployment never searched the web for this answer, and
  // the scope is remembered with the answer so a later status change cannot
  // relabel it.
  if (message.via === 'research') return researchLabel(message, state.status);
  if (message.via === 'fallback') return 'local CPU fallback · grounded';
  const base = MODE_LABELS[message.mode] || 'local';
  if (message.deviceMemory) {
    return `${base} · ${message.deviceMemory} device ${message.deviceMemory === 1 ? 'memory' : 'memories'}`;
  }
  if (message.app) return `${base} · app`;
  if (message.composed) return `${base} · composed`;
  if (message.via === 'meaning') return `${base} · by meaning`;
  if (message.via === 'phrasing') return `${base} · matched phrasing`;
  if (message.via === 'alias') return `${base} · matched alias`;
  if (message.via === 'rare-slot') return `${base} · rare slot`;
  return base;
};

/* The page or app the model built lives in the transcript as a rendered
   preview, not as code. It is self-contained and runs in an opaque sandbox:
   scripts may run, but the frame never gets same-origin access. */
function pageHtml(message) {
  if (!message.page) return '';
  return `
      <div class="page-preview">
        <div class="page-preview-head">
          <span class="micro">preview</span>
          <span class="page-preview-note">${esc(message.pageTemplate || 'page')} · self-contained</span>
          <button type="button" class="page-preview-open" data-open-preview>Open workspace preview</button>
          <button type="button" class="page-preview-open" data-publish-site>Publish</button>
        </div>
        <iframe title="What Kiln built" sandbox="allow-scripts allow-forms allow-modals allow-popups" srcdoc="${esc(message.page)}" loading="lazy"></iframe>
      </div>`;
}

function safeSourceUrl(value) {
  return /^https?:\/\//i.test(String(value || '')) ? esc(value) : '';
}

function citationsHtml(message) {
  const citations = Array.isArray(message.citations) ? message.citations : [];
  const references = Array.isArray(message.references)
    ? message.references.filter((entry) => typeof entry === 'string' && entry.trim())
    : [];
  if (!citations.length && !references.length) return '';
  const items = citations
    .map((citation) => {
      const url = safeSourceUrl(citation.url);
      const title = esc(citation.title || citation.url || 'source');
      return `<li>${url ? `<a href="${url}" target="_blank" rel="noreferrer noopener">${title}</a>` : title}</li>`;
    })
    .join('');
  const referenceItems = references.map((reference) => `<li>${esc(reference)}</li>`).join('');
  return `
      <div class="citations">
        ${citations.length ? `<span class="micro">Sources · fetched as untrusted data</span><ol>${items}</ol>` : ''}
        ${references.length ? `<span class="micro refs-label">References · APA</span><ol>${referenceItems}</ol>` : ''}
      </div>`;
}

function answerDetailsHtml(message) {
  const details = describeAnswer(message);
  if (!details) return '';
  const sources = details.sources.length
    ? `<div class="answer-details-sources"><span class="micro">Knowledge records</span><ul>${details.sources.map((source) => `<li>${esc(source)}</li>`).join('')}</ul></div>`
    : '';
  return `
    <details class="answer-details">
      <summary>
        <span>Answer details</span>
        <span class="answer-details-method">${esc(details.method)}</span>
      </summary>
      <div class="answer-details-body">
        <p class="answer-details-explanation">${esc(details.explanation)}</p>
        <div class="answer-details-evidence">
          <span class="micro">Evidence check</span>
          <p>${esc(details.evidence)}</p>
        </div>
        ${sources}
      </div>
    </details>`;
}

function thinkingHtml(message) {
  const plan = message.thinking;
  if (!plan || !Array.isArray(plan.steps) || !plan.steps.length) return '';
  const steps = plan.steps.map((step) => `<li>${esc(step)}</li>`).join('');
  return `
      <details class="plan">
        <summary>Processing route</summary>
        <ol>${steps}</ol>
      </details>`;
}

function renderModels() {
  $('#modelList').innerHTML = state.models
    .map((model) => {
      const trained = model.examples.filter((example) => example.user.trim() && example.assistant.trim()).length;
      return `
        <button type="button" class="model-item${model.id === state.activeId ? ' is-active' : ''}" data-model="${model.id}">
          <span class="model-dot" aria-hidden="true"></span>
          <span class="model-text">
            <span class="model-name">${esc(model.name || 'Untitled model')}</span>
            <span class="model-meta">${trained} example${trained === 1 ? '' : 's'} · local</span>
          </span>
        </button>`;
    })
    .join('');
}

function chatTitle(messages, model, customTitle = '') {
  const named = String(customTitle || '').replace(/\s+/g, ' ').trim();
  if (named) return named.length > 64 ? `${named.slice(0, 63).trimEnd()}…` : named;
  const first = messages.find(
    (message) => message.role === 'user' && String(message.content || '').trim(),
  );
  const text = String(first?.content || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return `${model?.name || 'Untitled'} chat`;
  return text.length > 64 ? `${text.slice(0, 63).trimEnd()}…` : text;
}

function historyWhen(value) {
  if (!Number.isFinite(value)) return 'saved';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'saved';
  const today = new Date();
  return date.toDateString() === today.toDateString()
    ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function archiveMessages(model, messages, customTitle = '') {
  if (!model || !Array.isArray(messages)) return false;
  const clean = messages
    .filter((message) => message && typeof message === 'object')
    .map(({ pending, teachOpen, ...message }) => message);
  if (!clean.length) return false;
  state.history.unshift({
    id: uid(),
    modelId: model.id,
    title: chatTitle(clean, model, customTitle),
    messages: clean,
    updatedAt: Date.now(),
  });
  return true;
}

function archiveCurrent() {
  const model = active();
  return model ? archiveMessages(model, convo(model.id).messages, convo(model.id).title) : false;
}

function historyRow(key, current, attrs, title, meta) {
  if (state.editingChat === key) {
    return `
      <div class="history-row is-editing">
        <label class="sr-only" for="rename-${esc(key)}">Chat name</label>
        <input id="rename-${esc(key)}" class="history-rename" data-rename-input="${esc(key)}" value="${esc(title)}" maxlength="80" autocomplete="off" />
        <div class="history-actions">
          <button type="button" class="tool-btn" data-save-rename="${esc(key)}">Save</button>
        </div>
      </div>`;
  }
  return `
    <div class="history-row${current ? ' is-current' : ''}">
      <button type="button" class="history-item${current ? ' is-current' : ''}" ${attrs} title="${esc(title)}">
        <span class="history-title">${esc(title)}</span>
        <span class="history-meta">${esc(meta)}</span>
      </button>
      <div class="history-actions">
        <button type="button" class="tool-btn" data-rename-chat="${esc(key)}" aria-label="Rename chat: ${esc(title)}">Rename</button>
        <button type="button" class="tool-btn" data-delete-chat="${esc(key)}" aria-label="Delete chat: ${esc(title)}">Delete</button>
      </div>
    </div>`;
}

function renderHistory() {
  const list = $('#historyList');
  const block = $('#historyBlock');
  const count = $('#historyCount');
  if (!list) return;

  const known = new Map(state.models.map((model) => [model.id, model]));
  const chats = state.history.filter((chat) => known.has(chat.modelId));
  const model = active();
  const current = model ? convo(model.id).messages : [];
  const total = chats.length + (current.length ? 1 : 0);
  if (block) block.classList.toggle('is-empty', total === 0);
  if (count) count.textContent = total ? String(total) : '';

  if (!total) {
    list.innerHTML =
      '<p class="history-empty">No chats yet. Starting a new chat keeps the old one here.</p>';
    return;
  }

  const items = [];
  if (current.length && model) {
    const title = chatTitle(current, model, convo(model.id).title);
    items.push(
      historyRow(
        'current',
        true,
        'data-current="1" aria-current="true"',
        title,
        `${model.name || 'Untitled model'} · ${current.length} msg${current.length === 1 ? '' : 's'} · current`,
      ),
    );
  }

  for (const chat of chats) {
    const chatModel = known.get(chat.modelId);
    const messages = chat.messages.length;
    const title = chatTitle(chat.messages, chatModel, chat.title);
    items.push(
      historyRow(
        chat.id,
        false,
        `data-history="${esc(chat.id)}"`,
        title,
        `${chatModel.name || 'Untitled model'} · ${messages} msg${messages === 1 ? '' : 's'} · ${historyWhen(chat.updatedAt)}`,
      ),
    );
  }

  list.innerHTML = items.join('');
  const input = $('[data-rename-input]', list);
  if (input) {
    input.focus();
    input.select();
  }
}

function queryBefore(messages, index) {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    if (messages[cursor]?.role === 'user') return messages[cursor].content || '';
  }
  return '';
}

function messageTools(message, index) {
  const usage = message.usage?.total ? `<span class="usage">${message.usage.total} tokens</span>` : '';
  const copy = message.content
    ? `<button type="button" class="tool-btn" data-copy="${index}">Copy</button>`
    : '';
  const why = message.why && state.auth.owner
    ? `<button type="button" class="tool-btn is-visible" data-why="${index}">Why this answer</button>`
    : '';
  const teach =
    message.mode === 'unknown'
      ? `<button type="button" class="tool-btn is-visible is-teach" data-teach="${index}">Teach this miss</button>`
      : '';
  const messages = convo(active().id).messages;
  const regenerate =
    message.role === 'assistant' &&
    !state.streaming &&
    message.content &&
    index === messages.length - 1 &&
    index > 0
      ? `<button type="button" class="tool-btn" data-regenerate="${index}">Regenerate</button>`
      : '';
  const edit =
    message.role === 'user' && !state.streaming
      ? `<button type="button" class="tool-btn" data-edit-user="${index}">Edit</button>`
      : '';
  const speaking = state.speaking.index === index;
  const ttsReady = Boolean(state.audio.tts);
  const speak =
    message.role === 'assistant' && message.content && !message.pending
      ? `<button type="button" class="tool-btn${ttsReady ? '' : ' is-muted'}" data-speak="${index}" aria-disabled="${ttsReady ? 'false' : 'true'}" title="${ttsReady ? 'Read this reply aloud on this computer' : 'Spoken replies need the local speech service'}">${speaking && state.speaking.playing ? 'Pause voice' : speaking ? 'Resume voice' : 'Listen'}</button>${speaking ? `<button type="button" class="tool-btn" data-stop-speak="${index}">Stop voice</button>` : ''}`
      : '';
  return `${why}${teach}${copy}${regenerate}${edit}${speak}${usage}`;
}

function teachForm(index, model) {
  const messages = convo(model.id).messages;
  const query = queryBefore(messages, index);
  if (!query) return '';
  return `
    <div class="teach-miss" data-teach-form="${index}">
      <div class="teach-head">
        <span class="micro">Teach from miss</span>
        <button type="button" class="tool-btn is-visible" data-cancel-teach="${index}">Cancel</button>
      </div>
      <p class="teach-query"><span class="micro">Missed question</span>${esc(query)}</p>
      <label class="sr-only" for="teach-answer-${index}">Corrected answer</label>
      <textarea id="teach-answer-${index}" class="teach-answer" rows="4" placeholder="Write the answer Kiln should give next time…"></textarea>
      <div class="teach-actions">
        <span>Saved to <b>${esc(model.name || 'this model')}</b> examples</span>
        <button type="button" class="teach-save" data-save-teach="${index}">Save training example</button>
      </div>
    </div>`;
}

function messageHtml(message, index, model) {
  if (message.role === 'user') {
    return `
      <article class="msg msg-user" data-index="${index}">
        <div class="msg-head"><span class="msg-label">You</span></div>
        <div class="bubble">${esc(message.content)}</div>
        <div class="msg-foot">${messageTools(message, index)}</div>
      </article>`;
  }

  const caret = message.pending ? '<span class="caret" aria-hidden="true"></span>' : '';
  // A list answering "give me ideas" is a set of choices, so each item can ask
  // Kiln to go deeper with one click. Ordinary lists stay plain text.
  const before = convo(model.id).messages[index - 1];
  const suggestions = Boolean(
    before?.role === 'user' && looksLikeIdeaRequest(before.content) && message.mode !== 'behavior',
  );

  return `
    <article class="msg msg-assistant" data-index="${index}">
      <div class="msg-head">
        <span class="dot" aria-hidden="true"></span>
        <span class="msg-label">${esc(model.name || 'Model')}</span>
        <span class="msg-model">${esc(modelName())} · ${esc(modeLabel(message))}</span>
      </div>
      <div class="prose">${renderMarkdown(message.content, { citations: message.citations, suggestions })}${caret}</div>${pageHtml(message)}${citationsHtml(message)}${answerDetailsHtml(message)}${thinkingHtml(message)}
      ${message.teachOpen ? teachForm(index, model) : ''}
      <div class="msg-foot">${messageTools(message, index)}</div>
    </article>`;
}

function renderTranscript() {
  const model = active();
  const messages = convo(model.id).messages;
  $('#empty').hidden = messages.length > 0;
  $('#transcript').innerHTML = messages.map((message, index) => messageHtml(message, index, model)).join('');
  $('#emptyModelName').textContent = model.name || 'Untitled model';
  renderSetup();
}

function renderSetup() {
  const card = $('#setupCard');
  if (!card) return;
  const runtime = state.status?.runtime;
  const show = Boolean(state.status && runtime && !runtime.ok);
  card.hidden = !show;
  if (!show) return;
  $('#setupTitle').textContent = 'Finish setting up Kiln';
  $('#setupText').textContent =
    runtime.message ||
    'Kiln local model is not running. Chat replies wait until the runtime is ready; models and history stay on this device.';
  $('#setupSteps').hidden = false;
  $('#setupReady').hidden = true;
}

function paint(index) {
  const model = active();
  const message = convo(model.id).messages[index];
  const node = $(`.msg[data-index="${index}"]`);
  if (!message || !node) return;

  const prose = $('.prose', node);
  if (prose) {
    const before = convo(model.id).messages[index - 1];
    const suggestions = Boolean(
      before?.role === 'user' && looksLikeIdeaRequest(before.content) && message.mode !== 'behavior',
    );
    prose.innerHTML =
      renderMarkdown(message.content, { citations: message.citations, suggestions }) +
      (message.pending ? '<span class="caret"></span>' : '');
  }

  if (message.page && !$('.page-preview', node)) {
    const holder = document.createElement('div');
    holder.innerHTML = pageHtml(message).trim();
    const card = holder.firstElementChild;
    const foot = $('.msg-foot', node);
    if (card) node.insertBefore(card, foot || null);
  }

  const badge = $('.msg-model', node);
  if (badge) badge.textContent = `${modelName()} · ${modeLabel(message)}`;

  const foot = $('.msg-foot', node);
  if (foot) foot.innerHTML = messageTools(message, index);
}

function schedulePaint(index) {
  paintIndex = index;
  if (paintRequest) return;
  paintRequest = requestAnimationFrame(() => {
    paintRequest = 0;
    if (paintIndex >= 0) paint(paintIndex);
  });
}

function renderTraining() {
  const model = active();
  $('#trainTitle').textContent = model.name || 'Untitled model';
  $('#modelName').value = model.name || '';
  $('#instructions').value = model.instructions || '';
  $('#instrCount').textContent = (model.instructions || '').length;
  $('#deleteBtn').disabled = state.models.length < 2;
  renderExamples();
  renderKnowledge();
  renderSharedQueue();
}

/** Owner-only review queue for pairs other accounts opted in to share. */
function renderSharedQueue() {
  const head = $('#sharedHead');
  const list = $('#sharedQueue');
  if (!head || !list) return;
  const visible = Boolean(state.auth.owner && state.sharedLearning.available);
  head.hidden = !visible;
  list.hidden = !visible;
  if (!visible) return;

  if (!state.sharedQueue) {
    list.innerHTML = '<p class="empty-examples">Loading shared pairs…</p>';
    loadSharedQueue();
    return;
  }

  const { pending = [], counts = {} } = state.sharedQueue;
  const badge = $('#sharedCount');
  if (badge) badge.textContent = counts.pending ?? pending.length;

  if (!pending.length) {
    list.innerHTML = '<p class="empty-examples">Nothing waiting for review.</p>';
    return;
  }

  list.innerHTML = pending
    .map(
      (pair) => `
      <div class="shared-item" data-shared="${pair.id}">
        <p class="shared-prompt">${esc(pair.prompt)}</p>
        <p class="shared-answer">${esc(pair.answer)}</p>
        <div class="shared-meta">
          <span class="micro">${esc(pair.user_email || 'account')}</span>
          <div class="shared-actions">
            <button type="button" class="ghost-btn small" data-approve="${pair.id}">Approve</button>
            <button type="button" class="ghost-btn small" data-reject="${pair.id}">Reject</button>
          </div>
        </div>
      </div>`,
    )
    .join('');
}

async function loadSharedQueue() {
  if (!state.auth.owner || !state.sharedLearning.available) return;
  if (state.sharedQueue || state.sharedQueueLoading) return;
  state.sharedQueueLoading = true;
  try {
    const response = await fetch('/api/learning/pending');
    if (!response.ok) throw new Error('shared queue unavailable');
    state.sharedQueue = await response.json();
  } catch {
    state.sharedQueue = { pending: [], counts: {} };
  } finally {
    state.sharedQueueLoading = false;
  }
  if (document.body.classList.contains('train-open')) renderSharedQueue();
}

async function moderateShared(id, decision) {
  if (state.sharedBusy) return;
  state.sharedBusy = true;
  try {
    const response = await fetch('/api/learning/moderate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: Number(id), decision }),
    });
    if (!response.ok) throw new Error('Could not review that pair.');
    if (state.sharedQueue) {
      state.sharedQueue.pending = state.sharedQueue.pending.filter(
        (pair) => pair.id !== Number(id),
      );
      state.sharedQueue.counts.pending = Math.max(0, (state.sharedQueue.counts.pending || 1) - 1);
    }
    renderSharedQueue();
    toast(decision === 'approve' ? 'Approved for every account.' : 'Rejected.');
  } catch (error) {
    toast(error.message || 'Could not review that pair.');
  } finally {
    state.sharedBusy = false;
  }
}

function renderExamples() {
  const model = active();
  const list = $('#examples');
  $('#exampleCount').textContent = model.examples.length;

  const learnedCount = model.examples.filter((example) => example.learned).length;
  const clearBtn = $('#clearLearnedBtn');
  if (clearBtn) {
    clearBtn.hidden = learnedCount === 0;
    clearBtn.textContent = `Clear learned (${learnedCount})`;
  }

  if (!model.examples.length) {
    list.innerHTML =
      '<p class="empty-examples">No examples yet. Add a question and the answer you want — it becomes something the model can recall.</p>';
    return;
  }

  list.innerHTML = model.examples
    .map(
      (example, index) => `
      <div class="example" data-example="${index}">
        <div class="example-head">
          <span class="micro">Example ${String(index + 1).padStart(2, '0')}${example.learned ? '<span class="example-learned">learned</span>' : ''}</span>
          ${example.learned
            ? `<button type="button" class="ex-remove" data-forget="${index}" aria-label="Forget learned example ${index + 1}">Forget</button>`
            : `<button type="button" class="ex-remove" data-remove="${index}" aria-label="Remove example ${index + 1}">✕</button>`}
        </div>
        <textarea class="ex-user" placeholder="User says…" aria-label="Example ${index + 1} prompt">${esc(example.user)}</textarea>
        <textarea class="ex-assistant" placeholder="Model answers…" aria-label="Example ${index + 1} answer">${esc(example.assistant)}</textarea>
      </div>`,
    )
    .join('');
}

function renderKnowledge() {
  const list = $('#knowledge');
  if (!list) return;
  const data = state.knowledge;
  const counter = $('#knowledgeCount');

  if (!data) {
    if (counter) counter.textContent = '0';
    list.innerHTML = '<p class="empty-examples">Chat runs on the local Kiln model. The old trained retrieval corpus was retired in v0.0.1.</p>';
    return;
  }

  const teachers = Object.entries(data.teachers || {}).sort((left, right) => right[1] - left[1]);
  const total = teachers.reduce((sum, entry) => sum + entry[1], 0);
  if (counter) counter.textContent = total;

  const chips = teachers
    .map(
      ([name, count]) =>
        `<span class="teacher-chip">${esc(name)} <b>${count}</b></span>`,
    )
    .join('');

  const recent = [...(data.recent || [])]
    .reverse()
    .slice(0, 5)
    .map(
      (item) => `
      <li class="knowledge-item">
        <span class="knowledge-prompt">${esc(item.prompt)}</span>
        <span class="knowledge-teacher">${esc(item.teacher)}${item.model ? ` · ${esc(item.model)}` : ''}</span>
      </li>`,
    )
    .join('');

  list.innerHTML = `<div class="teacher-chips">${chips}</div>${
    recent ? `<ul class="knowledge-list">${recent}</ul>` : ''
  }`;
}

/* ── Memory inspector ───────────────────────────────────── */

function whyCard(label, memory, tone = '') {
  if (!memory) return '';
  const via =
    memory.via === 'alias'
      ? 'exact alias'
      : memory.via === 'phrasing'
        ? 'matched phrasing'
        : memory.via === 'meaning'
          ? 'by meaning'
          : memory.via === 'rare-slot'
            ? 'rare slot'
            : 'lexical';
  const metrics = [
    `${Math.round((memory.score || 0) * 100)}% score`,
    `${memory.hits || 0} hits`,
    `${Math.round((memory.coverage || 0) * 100)}% coverage`,
  ].join(' · ');
  return `
    <article class="why-card${tone ? ` is-${tone}` : ''}">
      <div class="why-card-head">
        <span class="micro">${esc(label)}</span>
        <span class="why-badge">${esc(via)}</span>
      </div>
      <p class="why-prompt">${esc(memory.prompt || '')}</p>
      <div class="why-answer">${renderMarkdown(memory.answer || '')}</div>
      <p class="why-meta">${esc(metrics)} · ${esc(memory.teacher || 'seed')}</p>
    </article>`;
}

function renderWhy() {
  const panel = $('#whyPanel');
  if (!panel) return;
  const why = state.inspectWhy;
  if (!why) {
    panel.hidden = true;
    panel.innerHTML = '';
    return;
  }

  panel.hidden = false;
  const winner = why.winner ? whyCard('Winning memory', why.winner, 'winner') : '';
  const runnerUp = why.winner && why.runnerUp ? whyCard('Runner-up', why.runnerUp, 'runner') : '';
  const composed = why.synthesis?.sources?.length
    ? `<p class="why-threshold">Composed from ${why.synthesis.sourceCount} local ${why.synthesis.sourceCount === 1 ? 'memory' : 'memories'}: ${why.synthesis.sources.map((source) => esc(source)).join(' · ')}</p>`
    : '';
  const closest = !why.winner && why.closest ? whyCard('Closest memory', why.closest, 'closest') : '';
  const threshold = why.thresholds
    ? why.winner?.via === 'rare-slot'
      ? 'The winning memory matched a rare identifying slot; the normal recall thresholds were not relaxed.'
      : `Needs ${Math.round(why.thresholds.recall * 100)}% score or ${Math.round(why.thresholds.coverage * 100)}% memory coverage.`
    : '';
  panel.innerHTML = `
    <div class="why-head">
      <span class="micro">Why this answer</span>
      <button type="button" class="tool-btn is-visible" data-clear-why>Clear</button>
    </div>
    <p class="why-query">“${esc(why.query || '')}”</p>
    ${winner || '<p class="why-empty">No memory cleared the recall gate for this question.</p>'}
    ${winner ? runnerUp : closest}
    ${winner && !runnerUp ? '<p class="why-empty">No distinct runner-up memory survived the filter.</p>' : ''}
    ${composed}
    ${threshold ? `<p class="why-threshold">${esc(threshold)}</p>` : ''}`;
}

function renderMemoryResults() {
  const list = $('#memoryResults');
  const hint = $('#memoryHint');
  if (!list || !hint) return;

  if (state.memoryLoading) {
    hint.textContent = 'Searching local memories…';
    list.innerHTML = '<p class="memory-empty">Reading the trained index…</p>';
    return;
  }
  if (state.memoryError) {
    hint.textContent = 'Memory search unavailable';
    list.innerHTML = `<p class="memory-empty">${esc(state.memoryError)}</p>`;
    return;
  }

  const memories = state.memories || [];
  const noun = state.memoryQuery.trim() ? 'matches' : 'memories';
  hint.textContent = `${state.memoryTotal} ${noun}${memories.length < state.memoryTotal ? ` · showing ${memories.length}` : ''}`;
  if (!memories.length) {
    list.innerHTML = '<p class="memory-empty">No trained memory matches that search.</p>';
    return;
  }

  list.innerHTML = memories
    .map(
      (memory, index) => `
        <button type="button" class="memory-result${state.selectedMemory === index ? ' is-selected' : ''}" data-memory-index="${index}">
          <span class="memory-result-top">
            <span class="memory-result-prompt">${esc(memory.prompt)}</span>
            <span class="memory-result-score">${memory.score ? `+${memory.score}` : 'all'}</span>
          </span>
          <span class="memory-result-meta">${esc(memory.teacher || 'seed')}${memory.model ? ` · ${esc(memory.model)}` : ''}</span>
        </button>`,
    )
    .join('');
}

function renderMemoryDetail() {
  const holder = $('#memoryDetail');
  if (!holder) return;
  const memory = state.memories?.[state.selectedMemory];
  if (!memory) {
    holder.innerHTML =
      '<p class="memory-empty">Select a memory to read the exact prompt, answer, and provenance.</p>';
    return;
  }
  holder.innerHTML = `
    <article class="memory-detail-card">
      <div class="memory-detail-head">
        <span class="micro">Selected memory</span>
        <span class="memory-result-meta">${esc(memory.teacher || 'seed')}${memory.model ? ` · ${esc(memory.model)}` : ''}</span>
      </div>
      <h3>${esc(memory.prompt)}</h3>
      <div class="memory-detail-answer prose">${renderMarkdown(memory.answer || '')}</div>
    </article>`;
}

function renderInspector() {
  if (!document.body.classList.contains('inspect-open')) return;
  const search = $('#memorySearch');
  if (search && search.value !== state.memoryQuery) search.value = state.memoryQuery;
  renderWhy();
  renderMemoryResults();
  renderMemoryDetail();
}

async function loadMemories(query = state.memoryQuery) {
  const request = ++memoryRequest;
  state.memoryLoading = true;
  state.memoryError = '';
  renderMemoryResults();
  try {
    const response = await fetch(`/api/memories?q=${encodeURIComponent(query)}`);
    if (!response.ok) throw new Error('The local memory index did not load.');
    const data = await response.json();
    if (request !== memoryRequest) return;
    state.memories = Array.isArray(data.memories) ? data.memories : [];
    state.memoryTotal = Number.isFinite(Number(data.total)) ? Number(data.total) : state.memories.length;
    state.selectedMemory = null;
  } catch (error) {
    if (request !== memoryRequest) return;
    state.memories = [];
    state.memoryTotal = 0;
    state.memoryError = error.message || 'The local memory index did not load.';
  } finally {
    if (request !== memoryRequest) return;
    state.memoryLoading = false;
    renderMemoryResults();
    renderMemoryDetail();
  }
}

function setMemoryQuery(value) {
  state.memoryQuery = value;
  state.selectedMemory = null;
  state.memoryError = '';
  state.memoryLoading = true;
  memoryRequest += 1;
  renderMemoryResults();
  renderMemoryDetail();
  clearTimeout(memorySearchTimer);
  memorySearchTimer = setTimeout(() => loadMemories(value), 160);
}

/* ── Composer ────────────────────────────────────────────── */

function autosize() {
  const input = $('#input');
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 220)}px`;
}

function updateSendButton() {
  const button = $('#send');
  button.textContent = state.streaming ? 'Stop' : 'Send';
  button.classList.toggle('is-stop', state.streaming);
}

function scrollToBottom(smooth = false) {
  const scroll = $('#scroll');
  scroll.scrollTo({ top: scroll.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
}

/* ── Chat ────────────────────────────────────────────────── */

/** "Try again in 3h 12m" from the API's retry-after, when it sends one. */
function retryHint(retryAfter) {
  const seconds = Number(retryAfter);
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const minutes = Math.ceil(seconds / 60);
  const text = minutes >= 90 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
  return ` Try again in ${text}.`;
}

function friendlyError(info, status, retryAfter) {
  if (info?.error === 'sign_in_required') return info.message || 'Sign in to use Kiln.';
  if (info?.error === 'rate_limited') {
    return (info.message || 'Daily message limit reached for this network.') + retryHint(retryAfter);
  }
  if (info?.error === 'payload_too_large') {
    return info.message || 'That request was too large. Send a shorter message.';
  }
  if (info?.error === 'conversation_too_long') return 'This conversation is too long. Start a new chat.';
  if (info?.error === 'model_unavailable') return 'The model is not loaded on the server.';
  if (info?.error === 'research_unavailable') return info.message || 'Web research is not configured on this deployment.';
  if (info?.error === 'research_unreachable') return info.message || 'The research provider did not respond.';
  if (info?.error === 'research_no_web_index') return info.message || 'This deployment has literature search only.';
  if (info?.error === 'research_no_sources') return info.message || 'No usable sources came back for that question.';
  if (info?.error === 'research_timeout') return info.message || 'Web research timed out. Try a narrower question or retry.';
  if (info?.error === 'bad_research_query') return info.message || 'That research question was empty.';
  return info?.message || `Request failed (${status}).`;
}

async function researchReply(value, reply, index, messages) {
  const controller = new AbortController();
  abort = controller;
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, RESEARCH_TIMEOUT_MS);
  const papersOnly = researchScope(state.status) === 'papers';
  reply.content = papersOnly ? 'Searching the scholarly index…' : 'Researching the web…';
  reply.mode = 'researched';
  reply.via = 'research';
  // Stored with the reply so the transcript chip survives a deployment that
  // later adds or drops a web index.
  reply.researchScope = papersOnly ? 'papers' : 'web';
  reply.thinking = {
    intent: 'research',
    route: papersOnly ? 'scholarly-index' : 'private-research',
    parts: 0,
    steps: [
      'Read the question and kept the answer local-first.',
      papersOnly
        ? 'Searched the scholarly index connected to this deployment.'
        : 'Searched the web through the research provider configured here.',
      papersOnly ? 'Read the abstracts and full texts the index returned.' : 'Fetched and sanitized the most relevant pages.',
      'Composed an answer with server-selected citations.',
    ],
  };
  reply.pending = true;
  schedulePaint(index);
  try {
    const response = await fetch('/api/research/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: value }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const info = await response.json().catch(() => ({}));
      throw new Error(friendlyError(info, response.status, response.headers.get('retry-after')));
    }
    const data = await response.json();
    if (!data || typeof data.answer !== 'string' || !data.answer.trim()) {
      throw new Error('Research returned no answer.');
    }
    reply.content = data.answer.trim();
    reply.citations = Array.isArray(data.citations) ? data.citations : [];
    reply.references = Array.isArray(data.references) ? data.references : [];
    reply.mode = 'researched';
    reply.via = 'research';
    reply.pending = false;
    recordResearch(value, reply);
  } catch (error) {
    messages.splice(index, 1);
    if (timedOut) {
      state.error = 'Web research timed out. Try a narrower question or retry.';
    } else {
      state.error = error.name === 'AbortError' ? 'Research stopped.' : error.message || 'Research failed.';
    }
  } finally {
    clearTimeout(timeout);
    reply.pending = false;
    state.streaming = false;
    abort = null;
    persistNow();
    renderTranscript();
    renderHistory();
    renderError();
    updateSendButton();
    scrollToBottom();
    // One announcement per exchange, once the text has stopped changing.
    if (state.error) announce(state.error);
    else if (reply.content) announce(`Kiln replied: ${reply.content.replace(/\s+/g, ' ').slice(0, 160)}`);
  }
}

async function readStream(body, message, index) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let cut;
    while ((cut = buffer.indexOf('\n\n')) !== -1) {
      const raw = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);

      const line = raw.split('\n').find((entry) => entry.startsWith('data:'));
      if (!line) continue;

      let event;
      try {
        event = JSON.parse(line.slice(5).trim());
      } catch {
        continue;
      }

      if (event.error) throw new Error(event.message || 'The stream stopped early.');
      if (event.meta) {
        message.mode = event.meta.mode;
        message.score = event.meta.score;
        message.via = event.meta.via;
        message.teacher = event.meta.teacher;
        message.teacherModel = event.meta.teacherModel;
        message.page = event.meta.page;
        message.pageTemplate = event.meta.template;
        message.app = event.meta.app;
        message.why = event.meta.why;
        if (message.why?.winner?.teacher === 'this device') message.teacher = '';
        message.deviceMemory = Number(event.meta.deviceMemory) || 0;
        message.thinking = event.meta.thinking;
        message.composed = event.meta.composed;
        message.synthesis = event.meta.synthesis;
        message.citations = Array.isArray(event.meta.citations) ? event.meta.citations : [];
        message.references = Array.isArray(event.meta.references)
          ? event.meta.references.filter((entry) => typeof entry === 'string' && entry.trim())
          : [];
        schedulePaint(index);
      }
      if (event.text) {
        message.content += event.text;
        schedulePaint(index);
      }
      if (event.usage) message.usage = event.usage;
    }
  }

  buffer += decoder.decode();
}

async function send(text) {
  const value = text.trim();
  if (!value || state.streaming || state.locked) return;

  const model = active();
  const messages = convo(model.id).messages;

  if (state.editIndex !== null) cancelEditMessage(false);
  stopVoice();
  messages.push({ role: 'user', content: value });
  const index = messages.push({ role: 'assistant', content: '', pending: true }) - 1;
  const reply = messages[index];

  state.streaming = true;
  state.error = '';
  announce('Kiln is replying.');
  renderError();
  renderTranscript();
  renderModels();
  renderHistory();
  updateSendButton();
  scrollToBottom(true);

  const remembered = extractExplicitMemory(value);
  if (remembered) {
    const result = rememberMemory(localStorage, state.auth.user, {
      kind: 'fact',
      text: remembered.text,
      prompt: remembered.prompt,
    });
    renderDeviceMemorySummary();
    if (remembered.command) {
      answerFromMemory(
        reply,
        result.record && !result.blocked
          ? `Remembered on this device. “${remembered.text}”\n\nYou can inspect or clear it in Memory.`
          : 'I couldn’t save that on this device. Local storage may be blocked.',
      );
      return;
    }
    if (result.added) toast('Noted in device memory.');
  }

  if (isMemoryQuery(value)) {
    answerFromMemory(reply, formatMemoryRecall(deviceMemories()));
    return;
  }

  // The toggle sends only what the deployment can answer: with a scholarly
  // index and no web key, a general question would come back 422, so it stays
  // local and the composer note says why.
  if (state.researchMode && researchAppliesTo(value, state.status)) {
    await researchReply(value, reply, index, messages);
    return;
  }

  const payload = {
    persona: {
      name: model.name,
      instructions: model.instructions,
      // Redact at the boundary too: a hand-edited example must not smuggle a
      // key to the server on every request.
      examples: model.examples.map(({ user, assistant }) => ({
        user: redactSecrets(user),
        assistant: redactSecrets(assistant),
      })),
    },
    messages: messages.slice(0, index).map(({ role, content }) => ({ role, content })).filter((turn) => turn.content),
    mode: state.mode,
  };

  const relevantMemories = retrieveMemories(deviceMemories(), value, 3);
  if (relevantMemories.length) payload.deviceMemory = memoryDocs(relevantMemories);


  abort = new AbortController();

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: abort.signal,
    });

    if (!response.ok) {
      const info = await response.json().catch(() => ({}));
      throw new Error(friendlyError(info, response.status, response.headers.get('retry-after')));
    }

    await readStream(response.body, reply, index);
    if (reply.via === 'research') recordResearch(value, reply);

    // Fallback prose is grounded in retrieved evidence but is not a human-
    // reviewed lesson. Keep it out of the automatic training and sharing path.
    if (
      reply.via !== 'research' &&
      reply.via !== 'fallback' &&
      reply.via !== 'runtime' &&
      reply.via !== 'device-memory' &&
      !reply.deviceMemory
    ) {
      learnFromReply(value, reply);
    }
  } catch (error) {
    reply.pending = false;
    if (error.name === 'AbortError') {
      if (!reply.content) reply.content = 'Stopped.';
    } else if (error?.name === 'TypeError') {
      // fetch rejects with a TypeError when the request never reached the
      // network; "Failed to fetch" is not something a reader can act on.
      messages.splice(index, 1);
      state.error = 'You are offline. This reply needs the connection; send again when it is back.';
    } else {
      messages.splice(index, 1);
      state.error = error.message || 'Something went wrong.';
    }
  } finally {
    reply.pending = false;
    state.streaming = false;
    abort = null;
    persistNow();
    renderTranscript();
    renderHistory();
    renderError();
    updateSendButton();
    scrollToBottom();
    // One announcement per exchange, once the text has stopped changing.
    if (state.error) announce(state.error);
    else if (reply.content) announce(`Kiln replied: ${reply.content.replace(/\s+/g, ' ').slice(0, 160)}`);
    if (!state.error) maybeSpeakReply(index);
  }
}

/** A completed exchange becomes training data for the model that answered it. */
function learnFromReply(prompt, reply) {
  const model = active();
  if (!model || reply.via === 'fallback' || reply.via === 'local-model' || reply.via === 'runtime') return;
  // Research is learned separately through recordResearch, where it is
  // quality-gated and adapted before becoming an example. This path must not
  // re-learn the raw researched answer. Strip citation markers anyway for
  // callers that pass an older researched reply.
  const assistant = reply.via === 'research' ? stripCitationMarkers(reply.content) : reply.content;
  const next = learnFromExchange(model, {
    user: prompt,
    assistant,
    mode: reply.mode,
  });
  if (next === model) return;
  state.models = state.models.map((entry) => (entry.id === model.id ? next : entry));
  persistNow();
  // Opted-in accounts share the redacted pair; the server writes it as pending
  // and the owner decides whether every account can retrieve it. Researched
  // prose stays local: it is a page summary, not Kiln's own answer.
  if (
    state.sharedLearning.optedIn &&
    reply.via !== 'research' &&
    reply.via !== 'fallback' &&
    reply.via !== 'local-model' &&
    reply.via !== 'device-memory' &&
    !reply.deviceMemory
  ) {
    fetch('/api/learn', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt, answer: assistant }),
      keepalive: true,
    }).catch(() => {});
  }
  // Keep an open Training panel honest: the pair that was just learned should
  // appear immediately, badges and Forget button included.
  if (document.body.classList.contains('train-open')) renderTraining();
}

/* ── Actions ─────────────────────────────────────────────── */

function switchModel(id) {
  if (state.streaming) return toast('Stop the current reply first.');
  if (document.body.classList.contains('inspect-open')) closeInspector();
  state.activeId = id;
  persistNow();
  renderAll();
}

function openHistoryChat(id) {
  if (state.streaming) return toast('Stop the current reply first.');
  const chat = state.history.find((entry) => entry.id === id);
  if (!chat) return;
  const target = state.models.find((model) => model.id === chat.modelId);
  if (!target) {
    state.history = state.history.filter((entry) => entry.id !== id);
    persistNow();
    renderHistory();
    return toast('That model no longer exists.');
  }

  closeInspector();
  const current = active();
  if (current && current.id !== target.id) {
    archiveMessages(current, convo(current.id).messages, convo(current.id).title);
    convo(current.id).messages = [];
    delete convo(current.id).title;
    archiveMessages(target, convo(target.id).messages, convo(target.id).title);
    convo(target.id).messages = [];
    delete convo(target.id).title;
    state.activeId = target.id;
  } else if (current) {
    archiveMessages(current, convo(current.id).messages, convo(current.id).title);
  }

  const index = state.history.findIndex((entry) => entry.id === id);
  if (index < 0) return;
  const [restored] = state.history.splice(index, 1);
  const targetConvo = convo(target.id);
  targetConvo.messages = Array.isArray(restored.messages) ? restored.messages : [];
  if (restored.title) targetConvo.title = restored.title;
  persistNow();
  renderAll();
  $('#input').focus();
  scrollToBottom();
}

function clearLearnedExamples() {
  const model = active();
  if (!model) return;
  const next = clearLearned(model);
  if (next === model) return toast('No learned examples to clear.');
  state.models = state.models.map((entry) => (entry.id === model.id ? next : entry));
  persistNow();
  renderTraining();
  toast('Learned examples cleared');
}

function addModel() {
  if (state.streaming) return toast('Stop the current reply first.');
  const model = newModel(`Model ${String(state.models.length + 1).padStart(2, '0')}`);
  state.models.push(model);
  convo(model.id);
  state.activeId = model.id;
  persistNow();
  renderAll();
  openTraining();
  setTimeout(() => {
    $('#modelName').focus();
    $('#modelName').select();
  }, 260);
}

function deleteModel() {
  if (state.models.length < 2) return;
  const model = active();
  if (!confirm(`Delete "${model.name}"? Its training and chat go with it.`)) return;

  state.models = state.models.filter((entry) => entry.id !== model.id);
  delete state.convos[model.id];
  state.history = state.history.filter((chat) => chat.modelId !== model.id);
  state.activeId = state.models[0].id;
  persistNow();
  renderAll();
  toast('Model deleted');
}

function exportDataset() {
  const model = active();
  const examples = model.examples.filter((example) => example.user.trim() && example.assistant.trim());
  if (!examples.length) return toast('Add a complete example first.');

  const lines = examples.map((example) =>
    JSON.stringify({
      messages: [
        { role: 'system', content: model.instructions || `You are ${model.name}.` },
        { role: 'user', content: example.user.trim() },
        { role: 'assistant', content: example.assistant.trim() },
      ],
    }),
  );

  const blob = new Blob([`${lines.join('\n')}\n`], { type: 'application/x-ndjson' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${(model.name || 'model').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-training.jsonl`;
  link.click();
  URL.revokeObjectURL(url);
  toast(`Exported ${lines.length} example${lines.length === 1 ? '' : 's'}`);
}

function renderError() {
  $('#errorBanner').hidden = !state.error;
  $('#errorText').textContent = state.error || '';
}

function pickSuggestion(suggestion) {
  if (state.streaming) {
    toast('Stop the current reply first.');
    return;
  }
  const input = $('#input');
  input.value = `Tell me more about: ${suggestion.dataset.suggest}`;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  $('#composer').requestSubmit();
}

/**
 * One line for screen readers, so a streamed reply is announced when it lands
 * instead of token by token. The transcript itself is not a live region.
 */
function announce(message) {
  const node = $('#announcer');
  if (node) node.textContent = message;
}

function toast(message) {
  const node = $('#toast');
  node.textContent = message;
  node.classList.add('is-shown');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('is-shown'), 2200);
}

function requireOwner(action) {
  if (state.auth.owner) return true;
  toast(`Only the owner of this Kiln can ${action}.`);
  return false;
}

/** Hide owner-only resources and controls for everyone else. */
function applyRole() {
  const owner = Boolean(state.auth.owner);
  document.body.classList.toggle('is-guest', !owner);
  if (!owner) {
    closeTraining();
    closeInspector();
  }
}

function openInspector(index = null) {
  if (!requireOwner('inspect the trained memories')) return;
  const message = Number.isInteger(index) ? convo(active().id).messages[index] : null;
  closeTraining();
  state.inspectWhy = message?.why || null;
  document.body.classList.add('inspect-open');
  $('#memoriesBtn').setAttribute('aria-expanded', 'true');
  $('#inspector').setAttribute('aria-hidden', 'false');
  renderInspector();
  loadMemories(state.memoryQuery);
}

function closeInspector() {
  document.body.classList.remove('inspect-open');
  $('#memoriesBtn').setAttribute('aria-expanded', 'false');
  $('#inspector').setAttribute('aria-hidden', 'true');
  state.inspectWhy = null;
}

function openTraining() {
  if (!requireOwner('train a model')) return;
  closeInspector();
  // Re-open on a fresh queue: another account may have shared since last time.
  state.sharedQueue = null;
  document.body.classList.add('train-open');
  $('#trainBtn').setAttribute('aria-expanded', 'true');
  $('#train').setAttribute('aria-hidden', 'false');
  renderTraining();
}

function openTeach(index) {
  if (!requireOwner('teach a correction')) return;
  const message = convo(active().id).messages[index];
  if (!message || message.mode !== 'unknown') return;
  message.teachOpen = !message.teachOpen;
  renderTranscript();
  if (!message.teachOpen) return;
  requestAnimationFrame(() => {
    const field = $(`.msg[data-index="${index}"] .teach-answer`);
    field?.focus();
    field?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
}

function saveTeach(index) {
  const article = $(`.msg[data-index="${index}"]`);
  const answer = $('.teach-answer', article)?.value.trim() || '';
  const model = active();
  const messages = convo(model.id).messages;
  const query = queryBefore(messages, index);
  if (!query) return toast('This miss has no question to learn from.');
  if (!answer) {
    $('.teach-answer', article)?.focus();
    return toast('Write the corrected answer first.');
  }
  model.examples.push({ id: uid(), user: query, assistant: answer });
  messages[index].teachOpen = false;
  persistNow();
  renderTranscript();
  renderTraining();
  renderModels();
  toast('Saved. Kiln will use this example on your next question.');
}

function closeTraining() {
  document.body.classList.remove('train-open');
  $('#trainBtn').setAttribute('aria-expanded', 'false');
  $('#train').setAttribute('aria-hidden', 'true');
}

/* ── Wiring ──────────────────────────────────────────────── */

function latestPreview() {
  const messages = convo(active().id).messages;
  return [...messages].reverse().find((message) => message.page);
}

function openPreview(index) {
  const messages = convo(active().id).messages;
  const message = Number.isInteger(index) && index >= 0 ? messages[index] : latestPreview();
  if (!message?.page) return toast('Build a page first.');
  if (!window.KilnPreview) return toast('Preview pane is still loading.');
  window.KilnPreview.open({
    html: message.page,
    title: message.pageTemplate || 'Live preview',
  });
}

/* ── Published sites ─────────────────────────────────────── */

/**
 * Publishing turns the page Kiln just built into a public URL. It is the same
 * document as the preview, served from an opaque-origin sandbox, so a build
 * that misbehaves never runs as Kiln.
 */
async function publishPage(button) {
  const article = button.closest('.msg');
  const messages = convo(active().id).messages;
  const message = messages[Number(article?.dataset.index)];
  if (!message?.page) return toast('Build a page first.');

  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Publishing…';
  try {
    const response = await fetch('/api/sites', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ html: message.page, pageTemplate: message.pageTemplate || '' }),
    });
    const result = await response.json().catch(() => ({}));
    if (response.status === 401) return toast('Sign in to publish a site.');
    if (!response.ok) return toast(result.message || 'Could not publish that page.');

    const link = document.createElement('a');
    link.className = 'page-preview-open';
    link.href = result.url;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = 'Open live site ↗';
    button.replaceWith(link);
    if (state.sitesOpen) {
      state.sites = null;
      loadSites();
    }
    toast('Published. Anyone with the link can open it.');
  } catch {
    toast('Could not publish that page.');
  } finally {
    // A successful publish replaced the button with its link.
    if (button.isConnected) {
      button.disabled = false;
      button.textContent = label;
    }
  }
}

function sitesPanelHtml() {
  if (state.sites === null) return '<p class="account-hint">Loading…</p>';
  if (!state.sites.length) {
    return '<p class="account-hint">Nothing published yet. Ask Kiln for a page, then press Publish under its preview.</p>';
  }
  const rows = state.sites
    .map(
      (site) => `
      <div class="account-site">
        <a class="account-link" href="/s/${esc(site.id)}" target="_blank" rel="noopener">${esc(site.title)}</a>
        <button type="button" class="account-signout" data-unpublish="${esc(site.id)}">Unpublish</button>
      </div>`,
    )
    .join('');
  return `${rows}<p class="account-hint">Anyone with a link can open these. Unpublishing takes one offline immediately.</p>`;
}

function renderSitesPanel() {
  const menu = $('#sitesMenu');
  const button = $('#sitesBtn');
  if (!menu || !button) return;
  button.setAttribute('aria-expanded', String(state.sitesOpen));
  menu.hidden = !state.sitesOpen;
  menu.innerHTML = state.sitesOpen ? `<p class="micro">Published sites</p>${sitesPanelHtml()}` : '';
}

async function loadSites() {
  try {
    const response = await fetch('/api/sites');
    if (!response.ok) {
      state.sites = [];
      if (state.sitesOpen) renderSitesPanel();
      toast(response.status === 401 ? 'Sign in to publish sites.' : 'Could not load your published sites.');
      return;
    }
    const result = await response.json();
    state.sites = Array.isArray(result.sites) ? result.sites : [];
  } catch {
    state.sites = [];
  }
  if (state.sitesOpen) renderSitesPanel();
}

function toggleSites(open = !state.sitesOpen) {
  state.sitesOpen = open;
  if (open && state.accountOpen) toggleAccount(false);
  if (open && state.sites === null) loadSites();
  renderSitesPanel();
  if (open) $('#sitesMenu').querySelector('a, button')?.focus();
}

async function unpublishSite(id, button) {
  button.disabled = true;
  try {
    const response = await fetch(`/api/sites/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) return toast(result.message || 'Could not unpublish that site.');
    toast('Unpublished.');
    state.sites = null;
    await loadSites();
  } catch {
    toast('Could not unpublish that site.');
  } finally {
    button.disabled = false;
  }
}

function openLatestPreview() {
  openPreview(-1);
}

function renderAll() {
  renderModels();
  renderHistory();
  renderTranscript();
  renderTraining();
  renderInspector();
}

/* ── Account / Google sign-in ───────────────────────────── */

const ACCOUNT_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"></circle><path d="M4.5 21c0-4.1 3.4-7.5 7.5-7.5s7.5 3.4 7.5 7.5"></path></svg>';

function initials(user) {
  const source = String(user?.name || user?.email || '').trim();
  if (!source) return '?';
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length > 1) return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  return source.slice(0, 2).toUpperCase();
}

function renderAccount() {
  const button = $('#accountBtn');
  const avatar = $('#accountAvatar');
  const label = $('#accountLabel');
  const menu = $('#accountMenu');
  if (!button || !avatar || !label || !menu) return;

  const user = state.auth.user;
  const local = user?.local === true;
  const name = user ? String(user.name || user.email || 'Account') : '';
  label.textContent = local ? 'Local' : user ? name.split(/\s+/)[0] : 'Sign in';
  button.title = local
    ? 'Local mode · no account required'
    : user
      ? `${name} · Google account`
      : 'Sign in with Google';
  button.setAttribute('aria-expanded', String(state.accountOpen));

  const picture = user && /^https:\/\//i.test(user.picture || '') ? user.picture : '';
  avatar.innerHTML = picture
    ? `<img src="${esc(picture)}" alt="" referrerpolicy="no-referrer">`
    : user && !local
      ? esc(initials(user))
      : ACCOUNT_ICON;

  menu.hidden = !state.accountOpen;
  if (!state.accountOpen) {
    menu.innerHTML = '';
    return;
  }

  if (local) {
    if (state.clearHistoryConfirm) {
      menu.innerHTML = `
        <p class="micro">Local mode</p>
        <p class="account-name">This device</p>
        <div class="account-confirm" role="alert">
          <p>Delete every chat, model and training example saved in this browser? This cannot be undone.</p>
          <div class="account-confirm-actions">
            <button type="button" class="account-signout account-cancel" data-cancel-clear>Cancel</button>
            <button type="button" class="account-signout account-danger" data-confirm-clear>Delete local history</button>
          </div>
        </div>`;
      return;
    }
    menu.innerHTML = `
      <p class="micro">Local mode</p>
      <p class="account-name">This device</p>
      <p class="account-role">Owner · chats, training and build tools are open locally.</p>
      <p class="account-hint">No sign-in on loopback. A deployed Kiln still requires a Google account.</p>
      <button type="button" class="account-clear" data-clear-history>Clear local history</button>`;
    return;
  }

  if (user) {
    const email = user.email || 'this account';
    const role = state.auth.owner
      ? '<p class="account-role">Owner · you can train and inspect memories.</p>'
      : '<p class="account-role">Member · your chats train your own model.</p>';
    const claim =
      state.auth.owner || state.auth.ownerConfigured
        ? ''
        : state.auth.claimConfigured
          ? `<div class="account-claim">
               <p class="micro">Claim this deployment</p>
               <p class="account-role">Paste the KILN_OWNER_CLAIM token to become the owner.</p>
               <div class="account-claim-row">
                 <input id="claimToken" class="account-claim-input" type="password" autocomplete="off" spellcheck="false" aria-label="Owner claim token" placeholder="Claim token">
                 <button type="button" class="account-signout" data-claim>Claim</button>
               </div>
             </div>`
          : `<p class="account-role account-warn">No owner is configured. Set KILN_OWNER_EMAILS, or KILN_OWNER_CLAIM to allow claiming, and restart.</p>`;
    if (state.clearHistoryConfirm) {
      menu.innerHTML = `
        <p class="micro">Signed in with Google</p>
        <p class="account-name">${esc(user.name || 'Google account')}</p>
        <p class="account-email">${esc(user.email || '')}</p>
        <div class="account-confirm" role="alert">
          <p>Delete every chat, model and training example saved for <b>${esc(email)}</b> on this device? Other accounts and signed-out history stay untouched. This cannot be undone.</p>
          <div class="account-confirm-actions">
            <button type="button" class="account-signout account-cancel" data-cancel-clear>Cancel</button>
            <button type="button" class="account-signout account-danger" data-confirm-clear>Delete for this account</button>
          </div>
        </div>`;
      return;
    }
    menu.innerHTML = `
      <p class="micro">Signed in with Google</p>
      <p class="account-name">${esc(user.name || 'Google account')}</p>
      <p class="account-email">${esc(user.email || '')}</p>
      ${role}
      ${claim}
      ${state.sharedLearning.available
        ? `<label class="account-share">
             <input type="checkbox" data-share-opt-in ${state.sharedLearning.optedIn ? 'checked' : ''}>
             <span>Share my learned pairs for owner review</span>
           </label>
           <p class="account-hint">Redacted before upload. Only pairs the owner approves are reused, and only by this Kiln.</p>`
        : ''}
      <button type="button" class="account-signout" data-sign-out>Sign out</button>
      <button type="button" class="account-clear" data-clear-history>Clear local history</button>
      <p class="account-hint">This account's chats and models are stored only in this browser. Kiln does not save them.</p>`;
    return;
  }

  if (!state.auth.configured) {
    const missing = state.auth.missing.length
      ? `Missing: ${state.auth.missing.join(', ')}.`
      : 'Add the Google OAuth values to the Worker environment.';
    menu.innerHTML = `
      <p class="micro">Account</p>
      <p class="account-copy">Sign-in is not configured on this deployment. Access stays locked until it is.</p>
      <p class="account-hint">${esc(missing)} Add them to <code>.dev.vars</code> and restart the dev server.</p>`;
    return;
  }

  menu.innerHTML = `
    <p class="micro">Account</p>
    <p class="account-copy">Sign in with Google to keep this account's chats and models separate on this device.</p>
    <a class="account-link" href="/api/auth/google/start">Continue with Google</a>
    <p class="account-hint">Signed-out history is a separate bucket on this device. Kiln does not save either one.</p>`;
}

/**
 * A deployed Kiln opens only for a signed-in account. A direct loopback request
 * gets the local guest identity, so local development needs no sign-in.
 */
function applyAuthGate() {
  const gate = $('#authGate');
  const action = $('#authSignIn');
  const note = $('#authNote');
  if (!gate || !action || !note) return;

  const open = Boolean(state.auth.user);

  state.locked = !open;
  document.body.classList.toggle('locked', state.locked);
  gate.hidden = open;
  if (open) return;
  // Offline there is nothing to sign in to — the Google round trip cannot run —
  // so the gate says why instead of offering a button that goes nowhere.
  if (state.auth.offline) {
    action.hidden = true;
    note.textContent = 'You are offline. Sign in again once the connection is back.';
    return;
  }

  const missing = state.auth.missing.join(', ') || 'OAuth values';
  const redirect = `${location.origin}/api/auth/google/callback`;

  if (state.auth.configured) {
    action.hidden = false;
    action.textContent = 'Continue with Google';
    action.setAttribute('href', '/api/auth/google/start');
    note.textContent = 'Sign in to open Kiln. Your chats and training stay on this device under this account.';
  } else {
    action.hidden = true;
    note.textContent = `Sign-in is not configured on this deployment. Missing: ${missing}. Register ${redirect}, add both values to the Worker environment, then restart.`;
  }
}

const AUTH_MEMORY = 'kiln.v2:auth-memory';

/** The account this device last opened Kiln with, used only by the offline shell. */
function rememberAuth(auth) {
  try {
    if (auth?.user) {
      localStorage.setItem(
        AUTH_MEMORY,
        JSON.stringify({ user: auth.user, owner: Boolean(auth.owner) }),
      );
    } else {
      localStorage.removeItem(AUTH_MEMORY);
    }
  } catch {
    /* A blocked or full store only costs the offline shell its identity. */
  }
}

function recallAuth() {
  try {
    const remembered = JSON.parse(localStorage.getItem(AUTH_MEMORY) || 'null');
    return remembered?.user ? remembered : null;
  } catch {
    return null;
  }
}

async function loadAuth() {
  // A timeout fails closed: local mode still has to come from the Worker.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch('/api/auth/me', { signal: controller.signal });
    if (!response.ok) throw new Error('auth status unavailable');
    const data = await response.json();
    state.auth = {
      configured: Boolean(data.configured),
      missing: Array.isArray(data.missing) ? data.missing : [],
      user: data.user || null,
      owner: Boolean(data.owner),
      ownerConfigured: Boolean(data.ownerConfigured),
      claimConfigured: Boolean(data.claimConfigured),
      loaded: true,
      offline: false,
    };
    rememberAuth(state.auth);
  } catch (error) {
    // An unreachable Worker is not a signed-out account: offline, the shell
    // opens for the account this device last saw and marks itself offline. A
    // 401 or a server error still fails closed, and an unknown account still
    // has to sign in — nothing here guesses a local mode.
    const unreachable = error?.name === 'TypeError' || navigator.onLine === false;
    const remembered = unreachable ? recallAuth() : null;
    state.auth = remembered
      ? {
          configured: true,
          missing: [],
          user: remembered.user,
          owner: Boolean(remembered.owner),
          ownerConfigured: false,
          claimConfigured: false,
          loaded: true,
          offline: true,
        }
      : {
          configured: false,
          missing: [],
          user: null,
          owner: false,
          ownerConfigured: false,
          claimConfigured: false,
          loaded: true,
          // Signed out and unreachable: still offline, so the gate can explain.
          offline: unreachable,
        };
  } finally {
    clearTimeout(timer);
  }
  // Even a failed auth check stays locked; local mode is not a client guess.
  await loadSharedLearning();
  return state.auth;
}

async function loadSharedLearning() {
  if (!state.auth.user) {
    state.sharedLearning = { available: false, optedIn: false, loaded: true };
    return;
  }
  try {
    const response = await fetch('/api/learning/me');
    if (!response.ok) throw new Error('shared status unavailable');
    const data = await response.json();
    state.sharedLearning = {
      available: Boolean(data.available),
      optedIn: Boolean(data.optedIn),
      loaded: true,
    };
  } catch {
    state.sharedLearning = { available: false, optedIn: false, loaded: true };
  }
}

async function setSharedOptIn(enabled) {
  if (state.sharedBusy) return;
  state.sharedBusy = true;
  try {
    const response = await fetch('/api/learning/opt-in', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: Boolean(enabled) }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(
        data.error === 'shared_learning_unavailable'
          ? 'Shared learning is not configured here.'
          : 'Could not save that setting.',
      );
    }
    state.sharedLearning.optedIn = Boolean(data.optedIn);
    toast(
      state.sharedLearning.optedIn
        ? 'Sharing learned pairs for owner review.'
        : 'Sharing off. Your pairs stay on this device.',
    );
  } catch (error) {
    state.sharedLearning.optedIn = !enabled;
    toast(error.message || 'Could not save that setting.');
  } finally {
    state.sharedBusy = false;
    renderAccount();
  }
}

async function claimOwner() {
  const input = $('#claimToken');
  const token = input ? input.value.trim() : '';
  if (!token) return toast('Paste the claim token first.');

  try {
    const response = await fetch('/api/auth/claim', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.owner) {
      const code = data.error || '';
      throw new Error(
        code === 'bad_claim'
          ? 'That claim token is not correct.'
          : code === 'claim_not_configured'
            ? 'Claiming is not configured here.'
            : code === 'sign_in_required'
              ? 'Sign in again, then claim.'
              : 'Could not claim this deployment.',
      );
    }
    await loadAuth();
    applyRole();
    state.accountOpen = false;
    renderAccount();
    toast('You are the owner now.');
  } catch (error) {
    toast(error.message || 'Could not claim this deployment.');
  }
}

async function signOut() {
  if (state.streaming) return toast('Stop the current reply first.');
  try {
    const response = await fetch('/api/auth/logout', { method: 'POST' });
    if (!response.ok) throw new Error('sign out failed');
    await loadAuth();
    applyRole();
    state.sharedQueue = null;
    state.accountOpen = false;
    switchAccount(state.auth.user);
    renderAccount();
    applyAuthGate();
    toast(
      state.auth.user?.local
        ? 'Signed out. Local mode is still open.'
        : 'Signed out. Kiln is locked.',
    );
  } catch {
    toast('Could not sign out. Try again.');
  }
}

/** Delete only the signed-in account's bucket, then start that account fresh. */
function clearLocalHistory() {
  if (state.streaming) return toast('Stop the current reply first.');
  if (!state.auth.user?.sub) return;

  clearTimeout(saveTimer);
  saveTimer = 0;
  if (!clearStoredState(localStorage, storageKey)) {
    state.clearHistoryConfirm = false;
    renderAccount();
    return toast("Could not clear this device's local history.");
  }

  state.clearHistoryConfirm = false;
  state.accountOpen = false;
  load();
  closeTraining();
  closeInspector();
  renderAll();
  renderAccount();
  $('#accountBtn').focus();
  toast(
    state.auth.user?.local
      ? "Cleared this device's local chats and models."
      : "Cleared this account's local chats and models.",
  );
}

function toggleAccount(open = !state.accountOpen) {
  state.accountOpen = open;
  if (open && state.sitesOpen) toggleSites(false);
  state.clearHistoryConfirm = false;
  renderAccount();
  if (open) $('#accountMenu').querySelector('a, button')?.focus();
}

function reportAuthError() {
  const url = new URL(location.href);
  const reason = url.searchParams.get('auth_error');
  if (!reason) return;
  state.error = AUTH_ERRORS[reason] || 'Sign-in could not be completed. Try again.';
  renderError();
  url.searchParams.delete('auth_error');
  history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
}

function bind() {
  $('#accountBtn').addEventListener('click', (event) => {
    event.stopPropagation();
    toggleAccount();
  });
  $('#sitesBtn').addEventListener('click', (event) => {
    event.stopPropagation();
    toggleSites();
  });
  $('#sitesMenu').addEventListener('click', (event) => {
    const action = event.target.closest('[data-unpublish]');
    if (!action) return;
    event.preventDefault();
    unpublishSite(action.dataset.unpublish, action);
  });
  $('#accountMenu').addEventListener('change', (event) => {
    const toggle = event.target.closest('[data-share-opt-in]');
    if (toggle) setSharedOptIn(toggle.checked);
  });
  $('#accountMenu').addEventListener('click', (event) => {
    const action = event.target.closest(
      '[data-sign-out], [data-clear-history], [data-cancel-clear], [data-confirm-clear], [data-claim]',
    );
    if (!action) return;
    event.preventDefault();

    if (action.hasAttribute('data-sign-out')) {
      signOut();
      return;
    }
    if (action.hasAttribute('data-claim')) {
      claimOwner();
      return;
    }
    if (action.hasAttribute('data-clear-history')) {
      if (state.streaming) return toast('Stop the current reply first.');
      state.clearHistoryConfirm = true;
      renderAccount();
      $('#accountMenu [data-confirm-clear]')?.focus();
      return;
    }
    if (action.hasAttribute('data-cancel-clear')) {
      state.clearHistoryConfirm = false;
      renderAccount();
      $('#accountMenu [data-clear-history]')?.focus();
      return;
    }
    clearLocalHistory();
  });
  document.addEventListener('click', (event) => {
    if (state.sitesOpen && !event.composedPath().includes($('#sites'))) toggleSites(false);
    if (!state.accountOpen) return;
    // A menu action can re-render the menu, detaching the click target before
    // it bubbles here. The event path still knows the click came from inside.
    if (event.composedPath().includes($('#account'))) return;
    toggleAccount(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.sitesOpen) {
      toggleSites(false);
      return;
    }
    if (event.key !== 'Escape' || !state.accountOpen) return;
    toggleAccount(false);
    $('#accountBtn').focus();
  });
  $('#modelList').addEventListener('click', (event) => {
    const button = event.target.closest('[data-model]');
    if (button) switchModel(button.dataset.model);
  });

  $('#historyList').addEventListener('click', (event) => {
    const rename = event.target.closest('[data-rename-chat]');
    if (rename) {
      if (state.streaming) return toast('Stop the current reply first.');
      state.editingChat = rename.dataset.renameChat;
      renderHistory();
      return;
    }
    const saveRename = event.target.closest('[data-save-rename]');
    if (saveRename) {
      const key = saveRename.dataset.saveRename;
      const field = $(`[data-rename-input="${key}"]`, $('#historyList'));
      finishRenameChat(key, field?.value ?? '');
      return;
    }
    const remove = event.target.closest('[data-delete-chat]');
    if (remove) {
      deleteChat(remove.dataset.deleteChat);
      return;
    }
    const button = event.target.closest('[data-history], [data-current]');
    if (!button) return;
    if (button.dataset.current) {
      $('#input').focus();
      return;
    }
    openHistoryChat(button.dataset.history);
  });
  $('#historyList').addEventListener('keydown', (event) => {
    const input = event.target.closest('[data-rename-input]');
    if (!input) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      finishRenameChat(input.dataset.renameInput, input.value);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      state.editingChat = null;
      renderHistory();
    }
  });
  $('#historyList').addEventListener('focusout', (event) => {
    const input = event.target.closest('[data-rename-input]');
    if (!input) return;
    const key = input.dataset.renameInput;
    const value = input.value;
    setTimeout(() => {
      if (state.editingChat === key) finishRenameChat(key, value);
    }, 0);
  });

  $('#dismissError').addEventListener('click', () => {
    state.error = '';
    renderError();
  });

  $('#previewBtn').addEventListener('click', openLatestPreview);
  $('#addModelBtn').addEventListener('click', addModel);
  $('#clearLearnedBtn').addEventListener('click', clearLearnedExamples);
  $('#deleteBtn').addEventListener('click', deleteModel);
  $('#exportBtn').addEventListener('click', exportDataset);

  $('#trainBtn').addEventListener('click', () => {
    if (document.body.classList.contains('train-open')) closeTraining();
    else openTraining();
  });
  $('#closeTrain').addEventListener('click', closeTraining);

  $('#memoriesBtn').addEventListener('click', () => {
    if (document.body.classList.contains('inspect-open')) closeInspector();
    else openInspector();
  });
  $('#closeInspector').addEventListener('click', closeInspector);
  $('#memorySearch').addEventListener('input', (event) => setMemoryQuery(event.target.value));
  $('#memoryResults').addEventListener('click', (event) => {
    const result = event.target.closest('[data-memory-index]');
    if (!result) return;
    state.selectedMemory = Number(result.dataset.memoryIndex);
    renderMemoryResults();
    renderMemoryDetail();
  });
  $('#whyPanel').addEventListener('click', (event) => {
    if (!event.target.closest('[data-clear-why]')) return;
    state.inspectWhy = null;
    renderWhy();
  });

  $('#newChatBtn').addEventListener('click', () => {
    if (state.streaming) return toast('Stop the current reply first.');
    closeInspector();
    const saved = archiveCurrent();
    const chat = convo(active().id);
    chat.messages = [];
    delete chat.title;
    cancelEditMessage(false);
    stopVoice();
    persistNow();
    renderAll();
    if (saved) toast('Previous chat saved to history');
    $('#input').focus();
  });

  $('#modelName').addEventListener('input', (event) => {
    active().name = event.target.value;
    $('#trainTitle').textContent = event.target.value || 'Untitled model';
    $('#emptyModelName').textContent = event.target.value || 'Untitled model';
    renderModels();
    renderHistory();
    persist();
  });

  $('#instructions').addEventListener('input', (event) => {
    active().instructions = event.target.value;
    $('#instrCount').textContent = event.target.value.length;
    persist();
  });

  $('#examples').addEventListener('input', (event) => {
    const card = event.target.closest('[data-example]');
    if (!card) return;
    const example = active().examples[Number(card.dataset.example)];
    if (!example) return;
    if (event.target.classList.contains('ex-user')) example.user = event.target.value;
    if (event.target.classList.contains('ex-assistant')) example.assistant = event.target.value;
    renderModels();
    persist();
  });

  $('#sharedQueue').addEventListener('click', (event) => {
    const button = event.target.closest('[data-approve], [data-reject]');
    if (!button) return;
    moderateShared(
      button.dataset.approve || button.dataset.reject,
      button.hasAttribute('data-approve') ? 'approve' : 'reject',
    );
  });
  $('#examples').addEventListener('click', (event) => {
    const forget = event.target.closest('[data-forget]');
    if (forget) {
      const model = active();
      const next = forgetLearned(model, Number(forget.dataset.forget));
      if (next === model) return;
      state.models = state.models.map((entry) => (entry.id === model.id ? next : entry));
      persistNow();
      renderExamples();
      renderModels();
      toast('Forgotten');
      return;
    }

    const button = event.target.closest('[data-remove]');
    if (!button) return;
    const model = active();
    model.examples.splice(Number(button.dataset.remove), 1);
    persistNow();
    renderExamples();
    renderModels();
  });

  $('#addExample').addEventListener('click', () => {
    const model = active();
    model.examples.push({ id: uid(), user: '', assistant: '' });
    persistNow();
    renderExamples();
    renderModels();
    const cards = document.querySelectorAll('.example');
    const last = cards[cards.length - 1];
    last?.querySelector('.ex-user')?.focus();
  });

  $('#researchBtn').addEventListener('click', () => {
    if (!researchAvailable()) {
      return toast('Web research is not available on this deployment.');
    }
    if (state.streaming) return toast('Stop the current reply first.');
    state.researchMode = !state.researchMode;
    renderResearchMode();
    if (state.researchMode && researchScope(state.status) === 'papers') {
      toast('Scholarly search is on: evidence questions use the paper index, other questions stay local.');
    }
  });

  $('#composer').addEventListener('submit', (event) => {
    event.preventDefault();
    if (state.streaming) {
      abort?.abort();
      return;
    }
    const input = $('#input');
    const value = input.value;
    if (!value.trim()) return;
    if (state.editIndex !== null) {
      const messages = convo(active().id).messages;
      if (messages[state.editIndex]?.role === 'user') messages.splice(state.editIndex);
      cancelEditMessage(false);
    }
    input.value = '';
    autosize();
    send(value);
  });

  $('#cancelEdit')?.addEventListener('click', () => cancelEditMessage(true));
  $('#micBtn')?.addEventListener('click', toggleRecording);
  $('#speakBtn')?.addEventListener('click', toggleSpeakReplies);
  $('#modeSelect')?.addEventListener('change', (event) => {
    state.mode = ['chat', 'build', 'code', 'reason'].includes(event.target.value) ? event.target.value : 'chat';
    try {
      localStorage.setItem('kiln.site.mode', state.mode);
    } catch {
      /* storage blocked: keep the in-memory mode */
    }
  });

  $('#input').addEventListener('input', autosize);

  $('#input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      $('#composer').requestSubmit();
    }
  });

  // Suggestion clicks live in their own small module so the citation rule has
  // a direct regression test.
  bindSuggestionPicking($('#transcript'), pickSuggestion);

  $('#transcript').addEventListener('click', async (event) => {
    const publisher = event.target.closest('[data-publish-site]');
    if (publisher) {
      publishPage(publisher);
      return;
    }

    const opener = event.target.closest('[data-open-preview]');
    if (opener) {
      const article = opener.closest('.msg');
      openPreview(Number(article?.dataset.index));
      return;
    }

    const why = event.target.closest('[data-why]');
    if (why) {
      openInspector(Number(why.dataset.why));
      return;
    }

    // A citation is a link, not a transcript action. The suggestion picker
    // also ignores it; this guard keeps it from falling through to copy/teach.
    if (event.target.closest('a[href]')) return;

    const copyCode = event.target.closest('[data-copy-code]');
    if (copyCode) {
      const code = copyCode.closest('.code-block')?.querySelector('pre code');
      if (code) {
        try {
          await navigator.clipboard.writeText(code.textContent || '');
          toast('Code copied');
        } catch {
          toast('Copy blocked by the browser');
        }
      }
      return;
    }

    const editUser = event.target.closest('[data-edit-user]');
    if (editUser) {
      startEditMessage(Number(editUser.dataset.editUser));
      return;
    }

    const regenerate = event.target.closest('[data-regenerate]');
    if (regenerate) {
      regenerateReply(Number(regenerate.dataset.regenerate));
      return;
    }

    const speak = event.target.closest('[data-speak]');
    if (speak) {
      await speakMessage(Number(speak.dataset.speak));
      return;
    }

    const stopSpeak = event.target.closest('[data-stop-speak]');
    if (stopSpeak) {
      stopVoice();
      return;
    }

    const teach = event.target.closest('[data-teach]');
    if (teach) {
      openTeach(Number(teach.dataset.teach));
      return;
    }

    const cancel = event.target.closest('[data-cancel-teach]');
    if (cancel) {
      const message = convo(active().id).messages[Number(cancel.dataset.cancelTeach)];
      if (message) message.teachOpen = false;
      renderTranscript();
      return;
    }

    const save = event.target.closest('[data-save-teach]');
    if (save) {
      saveTeach(Number(save.dataset.saveTeach));
      return;
    }

    const button = event.target.closest('[data-copy]');
    if (!button) return;
    const message = convo(active().id).messages[Number(button.dataset.copy)];
    if (!message?.content) return;
    try {
      await navigator.clipboard.writeText(message.content);
      toast('Copied');
    } catch {
      toast('Copy blocked by the browser');
    }
  });

  $('#transcript').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || (!event.ctrlKey && !event.metaKey)) return;
    const field = event.target.closest('.teach-answer');
    if (!field) return;
    event.preventDefault();
    saveTeach(Number(field.closest('[data-teach-form]')?.dataset.teachForm));
  });

  $('#chips').addEventListener('click', (event) => {
    const chip = event.target.closest('[data-prompt]');
    if (!chip) return;
    const input = $('#input');
    input.value = chip.dataset.prompt;
    autosize();
    input.focus();
  });
}

/** Research needs a configured provider; a deployment without one reports false. */
function researchAvailable() {
  return state.status ? Boolean(state.status.research) : true;
}

function renderResearchMode() {
  const button = $('#researchBtn');
  if (!button) return;
  const available = researchAvailable();
  const scope = researchScope(state.status);
  // Never leave a toggle pressed for a feature this deployment cannot run.
  if (!available) state.researchMode = false;
  button.classList.toggle('is-on', state.researchMode);
  button.setAttribute('aria-pressed', String(state.researchMode));
  // aria-disabled rather than disabled: the control stays focusable, so the
  // reason is announced instead of silently missing from the tab order.
  button.setAttribute('aria-disabled', String(!available));

  // The label names what the toggle will actually search: a deployment with
  // only a scholarly index says so instead of promising the public web.
  const label =
    scope === 'papers'
      ? button.dataset.labelPapers
      : scope === 'off'
        ? button.dataset.labelOff
        : button.dataset.labelWeb;
  if (label) button.textContent = label;
  button.title = !available
    ? button.dataset.titleOff
    : scope === 'papers'
      ? button.dataset.titlePapers
      : button.dataset.titleOn;

  const note = $('#composerNote');
  if (note) {
    const text = !available
      ? note.dataset.unavailable
      : scope === 'papers'
        ? note.dataset.papers
        : note.dataset.available;
    if (text) note.textContent = text;
  }
  $('#input').placeholder = !state.researchMode
    ? 'Ask Kiln anything…'
    : scope === 'papers'
      ? 'Ask about a study, a paper, or the evidence…'
      : 'Ask a question and research the public web…';
}

function renderChips() {
  $('#chips').innerHTML = SUGGESTIONS.map(
    (prompt) => `<button type="button" class="chip" data-prompt="${esc(prompt)}">${esc(prompt)}</button>`,
  ).join('');
}

async function checkStatus() {
  const status = $('#engineStatus');
  try {
    const response = await fetch('/api/status');
    if (!response.ok) throw new Error('bad status');
    state.status = await response.json();
    state.model = state.status.model;
    state.knowledge = null;
    renderKnowledge();
    const runtime = state.status.runtime || {};
    status.classList.add('is-live');
    status.classList.remove('is-down');
    if (!runtime.ok && $('#engineStatus')) {
      status.classList.add('is-down');
      status.classList.remove('is-live');
    }
    $('#engineStatusText').textContent = runtime.ok
      ? `${state.model.name} · local runtime ready`
      : `${state.model.name} · model unavailable`;
    $('#engineName').textContent = state.model.name;
    $('#enginePairs').textContent = runtime.ok
      ? `local model · ${runtime.model || 'kiln-local'} · ${state.model.base} (${state.model.baseLicense})`
      : (runtime.message || 'Start the local runtime with npm run runtime:serve');
    $('#modelChipName').textContent = state.model.name;
    renderResearchMode();
    renderSetup();
  } catch (error) {
    status.classList.add('is-down');
    status.classList.remove('is-live');
    // Offline the shell still opens; the model is not available until the
    // connection is, and the status line has to say which one it is.
    const unreachable = error?.name === 'TypeError' || navigator.onLine === false;
    $('#engineStatusText').textContent = unreachable ? 'offline' : 'model unavailable';
    state.error = unreachable
      ? 'You are offline. The cached studio is open; replies and training resume when the connection is back.'
      : 'The model did not load. Check the server log.';
    renderError();
  }
}

/* ── Chat actions: rename, delete, edit, regenerate ─────── */

function beginRenameChat(key) {
  if (state.streaming) return toast('Stop the current reply first.');
  state.editingChat = key;
  renderHistory();
}

function finishRenameChat(key, raw) {
  const title = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (key === 'current') {
    const chat = convo(active().id);
    if (title) chat.title = title;
    else delete chat.title;
  } else {
    const chat = state.history.find((entry) => entry.id === key);
    if (chat && title) chat.title = title;
  }
  state.editingChat = null;
  persistNow();
  renderHistory();
  if (title) toast('Chat renamed');
}

function deleteChat(key) {
  if (state.streaming) return toast('Stop the current reply first.');
  if (state.editingChat === key) state.editingChat = null;
  if (key === 'current') {
    const chat = convo(active().id);
    chat.messages = [];
    delete chat.title;
    if (state.editIndex !== null) cancelEditMessage(true);
    stopVoice();
  } else {
    state.history = state.history.filter((entry) => entry.id !== key);
  }
  persistNow();
  renderAll();
  toast('Chat deleted');
}

function startEditMessage(index) {
  if (state.streaming) return toast('Stop the current reply first.');
  const messages = convo(active().id).messages;
  const message = messages[index];
  if (!message || message.role !== 'user') return;
  state.editIndex = index;
  const input = $('#input');
  input.value = message.content;
  autosize();
  $('#editText').textContent = 'Editing your message. Send to resend from here.';
  $('#editBanner').hidden = false;
  input.focus();
  try {
    input.setSelectionRange(input.value.length, input.value.length);
  } catch {
    /* some input types do not support selection */
  }
}

function cancelEditMessage(clearInput = true) {
  if (state.editIndex === null) return;
  state.editIndex = null;
  const banner = $('#editBanner');
  if (banner) banner.hidden = true;
  if (clearInput) {
    const input = $('#input');
    if (input) {
      input.value = '';
      autosize();
    }
  }
}

function regenerateReply(index) {
  if (state.streaming) return toast('Stop the current reply first.');
  const messages = convo(active().id).messages;
  const message = messages[index];
  if (!message || message.role !== 'assistant' || index !== messages.length - 1) return;
  let userIndex = -1;
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    if (messages[cursor]?.role === 'user') {
      userIndex = cursor;
      break;
    }
  }
  if (userIndex < 0) return;
  const prompt = messages[userIndex].content;
  messages.splice(userIndex);
  persistNow();
  renderTranscript();
  renderHistory();
  send(prompt);
}

/* ── Local voice and speech ─────────────────────────────── */

function savedVoiceLanguage() {
  try {
    const value = localStorage.getItem('kiln.site.voiceLang');
    if (value === 'auto' || value === 'en' || value === 'ar') return value;
  } catch {
    /* storage blocked */
  }
  return 'auto';
}

function languageForText(text) {
  const saved = savedVoiceLanguage();
  if (saved === 'en' || saved === 'ar') return saved;
  return /[\u0600-\u06FF]/.test(String(text || '')) ? 'ar' : 'en';
}

function setAudioState(data) {
  const stt = Boolean(data?.stt?.ok);
  const tts = Boolean(data?.tts?.ok);
  state.audio = {
    loaded: true,
    available: Boolean(data?.available ?? (stt || tts)),
    stt,
    tts,
    message: data?.message || '',
  };
  if (!tts) state.voiceReplies = false;
  renderAudioControls();
}

async function loadAudioStatus() {
  try {
    const response = await fetch('/api/audio/status', { credentials: 'same-origin' });
    if (!response.ok) throw new Error('status');
    setAudioState(await response.json());
  } catch {
    setAudioState({
      available: false,
      stt: { ok: false },
      tts: { ok: false },
      message: 'Local speech service is unavailable. Text chat keeps working.',
    });
  }
}

function renderAudioControls() {
  const mic = $('#micBtn');
  const speak = $('#speakBtn');
  if (!mic || !speak) return;
  const recording = Boolean(state.recording);
  const sttReady = Boolean(state.audio.stt);
  const ttsReady = Boolean(state.audio.tts);
  mic.setAttribute('aria-disabled', sttReady ? 'false' : 'true');
  mic.setAttribute('aria-pressed', recording ? 'true' : 'false');
  mic.textContent = recording ? 'Stop mic' : 'Mic';
  mic.classList.toggle('is-recording', recording);
  mic.title = sttReady
    ? recording
      ? 'Stop recording and transcribe on this computer'
      : 'Record a question with local speech recognition'
    : state.audio.message || 'Voice input needs the local speech service';
  speak.setAttribute('aria-pressed', state.voiceReplies ? 'true' : 'false');
  speak.setAttribute('aria-disabled', ttsReady ? 'false' : 'true');
  speak.classList.toggle('is-on', state.voiceReplies);
  speak.textContent = state.voiceReplies ? 'Speak replies: on' : 'Speak replies';
  speak.title = ttsReady
    ? 'Read Kiln replies aloud on this computer'
    : 'Spoken replies need the local speech service';
}

function stopVoice() {
  const speaking = state.speaking;
  if (speaking.audio) {
    try {
      speaking.audio.pause();
    } catch {
      /* already stopped */
    }
  }
  if (speaking.url) {
    try {
      URL.revokeObjectURL(speaking.url);
    } catch {
      /* ignore */
    }
  }
  const wasActive = speaking.index !== null;
  state.speaking = { index: null, playing: false, audio: null, url: null };
  if (wasActive && $('#transcript')) renderTranscript();
}

async function speakMessage(index) {
  const message = convo(active().id).messages[index];
  if (!message?.content) return;
  if (!state.audio.tts) {
    toast(state.audio.message || 'Spoken replies need the local speech service. Text replies still work.');
    return;
  }
  if (state.speaking.index === index && state.speaking.audio) {
    if (state.speaking.playing) {
      state.speaking.audio.pause();
      state.speaking.playing = false;
      toast('Voice paused');
    } else {
      try {
        await state.speaking.audio.play();
        state.speaking.playing = true;
      } catch {
        toast('Playback was blocked by the browser. Press Resume voice again.');
      }
    }
    renderTranscript();
    return;
  }
  stopVoice();
  const text = stripCitationMarkers(message.content).replace(/\s+/g, ' ').trim().slice(0, 2000);
  if (!text) return;
  try {
    const response = await fetch('/api/audio/speak', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, language: languageForText(text) }),
    });
    if (!response.ok) {
      const info = await response.json().catch(() => ({}));
      toast(info.message || 'Speech is not available right now. Text replies still work.');
      return;
    }
    const blob = await response.blob();
    if (!blob.size) {
      toast('Speech service returned no audio.');
      return;
    }
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    audio.addEventListener('ended', () => {
      if (state.speaking.audio !== audio) return;
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* ignore */
      }
      state.speaking = { index: null, playing: false, audio: null, url: null };
      renderTranscript();
    });
    audio.addEventListener('error', () => {
      if (state.speaking.audio !== audio) return;
      stopVoice();
      toast('Audio playback failed.');
    });
    state.speaking = { index, playing: true, audio, url };
    renderTranscript();
    try {
      await audio.play();
    } catch {
      state.speaking.playing = false;
      renderTranscript();
      toast('Playback was blocked by the browser. Press Resume voice again.');
    }
  } catch {
    toast('Could not reach the local speech service. Text replies still work.');
  }
}

function maybeSpeakReply(index) {
  if (!state.voiceReplies || !state.audio.tts) return;
  const message = convo(active().id).messages[index];
  if (!message?.content || message.pending) return;
  speakMessage(index);
}

function toggleSpeakReplies() {
  if (!state.audio.tts) {
    toast(state.audio.message || 'Spoken replies need the local speech service. Text replies still work.');
    return;
  }
  state.voiceReplies = !state.voiceReplies;
  try {
    localStorage.setItem('kiln.site.voiceReplies', state.voiceReplies ? 'on' : 'off');
  } catch {
    /* storage blocked: session only */
  }
  if (!state.voiceReplies) stopVoice();
  renderAudioControls();
  renderTranscript();
  toast(state.voiceReplies ? 'Spoken replies on' : 'Spoken replies off');
}

async function blobToWav(blob) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!Ctx || !Offline) throw new Error('audio decoding unavailable');
  const bytes = await blob.arrayBuffer();
  const ctx = new Ctx();
  let decoded;
  try {
    decoded = await new Promise((resolve, reject) => {
      const result = ctx.decodeAudioData(bytes, resolve, reject);
      if (result && typeof result.then === 'function') result.then(resolve, reject);
    });
  } finally {
    try {
      await ctx.close();
    } catch {
      /* ignore */
    }
  }
  const rate = 16000;
  const frames = Math.max(1, Math.ceil(decoded.duration * rate));
  const offline = new Offline(1, frames, rate);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start(0);
  const rendered = await offline.startRendering();
  const samples = rendered.getChannelData(0);
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeAscii = (offset, text) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0, offset = 44; i < samples.length; i += 1, offset += 2) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

async function toggleRecording() {
  if (state.recording) {
    try {
      state.recording.stop();
    } catch {
      state.recording = null;
      renderAudioControls();
    }
    return;
  }
  if (state.streaming) return toast('Stop the current reply first.');
  if (!state.audio.stt) {
    return toast(state.audio.message || 'Voice input needs the local speech service. Type your question instead.');
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    return toast('This browser cannot record audio. Type your question instead.');
  }
  stopVoice();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    return toast('Microphone permission was denied or no microphone was found.');
  }
  const chunks = [];
  let recorder;
  try {
    recorder = new MediaRecorder(stream);
  } catch {
    stream.getTracks().forEach((track) => track.stop());
    return toast('This browser cannot record audio. Type your question instead.');
  }
  state.recording = recorder;
  recorder.addEventListener('dataavailable', (event) => {
    if (event.data?.size) chunks.push(event.data);
  });
  recorder.addEventListener('stop', async () => {
    stream.getTracks().forEach((track) => track.stop());
    state.recording = null;
    renderAudioControls();
    if (!chunks.length) return;
    toast('Transcribing on this computer…');
    try {
      const wav = await blobToWav(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }));
      const response = await fetch('/api/audio/transcribe', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'audio/wav', 'x-kiln-language': savedVoiceLanguage() },
        body: wav,
      });
      const info = await response.json().catch(() => ({}));
      if (!response.ok) {
        return toast(info.message || 'Speech recognition is not available right now. Type your question instead.');
      }
      const text = String(info.text || '').trim();
      if (!text) return toast('No speech was recognised. Try again closer to the microphone.');
      const input = $('#input');
      input.value = input.value.trim() ? `${input.value.trim()} ${text}` : text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
      toast('Transcribed — edit it, then send.');
    } catch {
      toast('Could not transcribe the recording. Check the local speech service.');
    }
  });
  recorder.start();
  renderAudioControls();
  toast('Recording… press Mic again to stop.');
}

async function start() {
  reportAuthError();
  await loadAuth();
  applyRole();
  applyAuthGate();
  setStorageAccount(state.auth.user);
  load();
  const params = new URLSearchParams(window.location.search);
  const requestedModel = params.get('model');
  if (requestedModel) {
    const target = state.models.find((model) => model.id === requestedModel);
    if (target) state.activeId = target.id;
  }
  renderAccount();
  renderChips();
  try {
    const savedMode = localStorage.getItem('kiln.site.mode');
    if (['chat', 'build', 'code', 'reason'].includes(savedMode)) state.mode = savedMode;
    state.voiceReplies = localStorage.getItem('kiln.site.voiceReplies') === 'on';
  } catch {
    /* storage blocked: keep defaults */
  }
  const modeSelect = $('#modeSelect');
  if (modeSelect) modeSelect.value = state.mode;
  bind();
  renderAll();
  renderDeviceMemorySummary();
  const requestedChat = params.get('chat');
  if (requestedChat) openHistoryChat(requestedChat);
  // Site settings can choose the default research mode. This is read once on
  // load, so toggling research inside a chat still wins for that session.
  try {
    if (localStorage.getItem('kiln.site.research') === 'on') state.researchMode = true;
  } catch {
    /* storage blocked: keep the studio default */
  }
  renderResearchMode();
  renderAudioControls();
  if (state.auth.user) {
    loadAudioStatus();
  } else {
    setAudioState({
      available: false,
      stt: { ok: false },
      tts: { ok: false },
      message: 'Sign in to use the local speech service. Text chat keeps working.',
    });
  }
  updateSendButton();
  autosize();
  // Dashboard and landing actions can hand the studio a starting brief.
  const starterPrompt = params.get('prompt');
  if (starterPrompt && starterPrompt.trim()) {
    $('#input').value = starterPrompt.trim().slice(0, 4000);
    autosize();
    $('#input').focus();
  }
  checkStatus();
  $('#input').focus();
}

// Coming back online re-reads the account and the model, so an offline shell
// does not stay offline until the next reload.
window.addEventListener('online', () => {
  if (!state.auth.offline) return;
  loadAuth()
    .then(() => {
      applyRole();
      applyAuthGate();
      renderAccount();
      return checkStatus();
    })
    .catch(() => {});
});

start();
