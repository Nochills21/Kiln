/**
 * Device memory: durable facts and research findings that survive later chats.
 *
 * This is deliberately separate from the trained corpus and from a model's
 * chat history. It is stored in localStorage under the same account identity
 * used for history, so signing in or out never mixes two people's memories on
 * one browser. Nothing here is sent to a server for storage.
 */

export const MEMORY_PREFIX = 'kiln.memory.v1:';
export const MAX_MEMORIES = 100;
const MAX_TEXT = 1800;
const MAX_PROMPT = 400;

const STOPWORDS = new Set(
  `a an and are as at be been being but by can could did do does for from had has have
   he her him his how i if in into is it its just me more my no not of on or our out
   she should so some tell than that the their them then there these they this those
   to too us was we were what when where which who why will with would you your`
    .split(/\s+/)
    .filter(Boolean),
);

const clean = (value, max = MAX_TEXT) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

const asSentence = (value) => {
  const text = clean(value, 600);
  if (!text) return '';
  const capitalized = text.charAt(0).toUpperCase() + text.slice(1);
  return /[.!?]$/.test(capitalized) ? capitalized : `${capitalized}.`;
};

const id = () => {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch {
    /* fall through */
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
};

/** Storage key mirrors account storage, but in its own namespace. */
export function memoryStorageKey(user) {
  const sub = typeof user?.sub === 'string' ? user.sub.trim() : '';
  return `${MEMORY_PREFIX}${sub ? `acct:${sub}` : 'guest'}`;
}

function sourcesOf(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const list = [];
  for (const entry of value) {
    const raw = typeof entry === 'string' ? entry : entry?.url;
    if (typeof raw !== 'string') continue;
    try {
      const url = new URL(raw.trim());
      if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
      if (seen.has(url.href)) continue;
      seen.add(url.href);
      list.push(url.href);
      if (list.length >= 6) break;
    } catch {
      /* not a source URL */
    }
  }
  return list;
}

function cleanRecord(value) {
  if (!value || typeof value !== 'object') return null;
  const text = clean(value.text);
  if (!text) return null;
  const kind = value.kind === 'research' ? 'research' : 'fact';
  const prompt = clean(value.prompt || value.query || text, MAX_PROMPT);
  const now = Date.now();
  const created = Number(value.createdAt);
  const updated = Number(value.updatedAt);
  return {
    id: typeof value.id === 'string' && value.id.trim() ? value.id : id(),
    kind,
    text,
    prompt,
    query: kind === 'research' ? clean(value.query || prompt, MAX_PROMPT) : '',
    sources: sourcesOf(value.sources),
    createdAt: Number.isFinite(created) ? created : now,
    updatedAt: Number.isFinite(updated) ? updated : Number.isFinite(created) ? created : now,
  };
}

export function loadDeviceMemories(storage, user) {
  if (!storage) return [];
  try {
    const raw = storage.getItem(memoryStorageKey(user));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const records = Array.isArray(parsed) ? parsed : parsed?.memories;
    if (!Array.isArray(records)) return [];
    return records
      .map(cleanRecord)
      .filter(Boolean)
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(0, MAX_MEMORIES);
  } catch {
    return [];
  }
}

function writeAll(storage, user, memories) {
  if (!storage) return false;
  try {
    storage.setItem(
      memoryStorageKey(user),
      JSON.stringify({ version: 1, memories: memories.slice(0, MAX_MEMORIES) }),
    );
    return true;
  } catch {
    return false;
  }
}

function factPrompt(text) {
  const lower = text.toLowerCase();
  if (/^my name is\b/.test(lower) || /^call me\b/.test(lower)) return 'What is my name?';
  if (/^i prefer\b/.test(lower)) return 'What do I prefer?';
  if (/^i (?:work|live)\b/.test(lower)) return 'Where do I work or live?';
  return `What should Kiln remember? ${asSentence(text)}`;
}

/**
 * Saves a durable fact or a research finding. A repeated research prompt
 * updates the existing record instead of filling the list with duplicates.
 */
export function rememberMemory(storage, user, input) {
  const kind = input?.kind === 'research' ? 'research' : 'fact';
  const raw = clean(input?.text);
  if (!raw) return { added: false, updated: false, record: null, blocked: false };
  const text = kind === 'fact' ? asSentence(raw) : raw;
  const prompt = clean(input?.prompt || input?.query || (kind === 'research' ? raw : factPrompt(raw)), MAX_PROMPT);
  const query = kind === 'research' ? clean(input?.query || prompt, MAX_PROMPT) : '';
  const sources = kind === 'research' ? sourcesOf(input?.sources) : [];

  const memories = loadDeviceMemories(storage, user);
  const existing = memories.find((record) =>
    kind === 'research'
      ? record.kind === 'research' && record.query.toLowerCase() === query.toLowerCase()
      : record.kind === 'fact' && record.text.toLowerCase() === text.toLowerCase(),
  );

  if (existing) {
    if (existing.text === text && existing.prompt === prompt && existing.sources.join() === sources.join()) {
      return { added: false, updated: false, record: existing, blocked: false };
    }
    const updated = cleanRecord({
      ...existing,
      text,
      prompt,
      query,
      sources,
      updatedAt: Date.now(),
    });
    const next = memories.map((record) => (record.id === existing.id ? updated : record));
    return {
      added: false,
      updated: true,
      record: updated,
      blocked: !writeAll(storage, user, next),
    };
  }

  const record = cleanRecord({
    id: id(),
    kind,
    text,
    prompt,
    query,
    sources,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  const saved = writeAll(storage, user, [record, ...memories]);
  return { added: saved, updated: false, record, blocked: !saved };
}

export function rememberResearch(storage, user, { query, answer, references } = {}) {
  const text = clean(String(answer ?? '').replace(/\[\d+\]/g, ''), MAX_TEXT);
  const prompt = clean(query, MAX_PROMPT);
  if (!prompt || !text || isPersonalQuery(prompt)) {
    return { added: false, updated: false, record: null, blocked: false };
  }
  return rememberMemory(storage, user, {
    kind: 'research',
    text,
    prompt,
    query: prompt,
    sources: references,
  });
}

export function removeMemory(storage, user, memoryId) {
  const memories = loadDeviceMemories(storage, user);
  const next = memories.filter((record) => record.id !== memoryId);
  if (next.length === memories.length) return false;
  return writeAll(storage, user, next);
}

export function clearDeviceMemories(storage, user) {
  if (!storage) return false;
  try {
    storage.removeItem(memoryStorageKey(user));
    return true;
  } catch {
    return false;
  }
}

/** Finds explicit "remember this" instructions and durable personal facts. */
export function extractExplicitMemory(input) {
  const text = clean(input, 800);
  if (!text) return null;

  const command = text.match(
    /^(?:please\s+)?(?:remember|keep in mind|don't forget|do not forget)(?:\s+that)?\s+(.+)$/i,
  );
  if (command) {
    const body = command[1].trim();
    if (body.length < 3 || body.length > 500 || body.endsWith('?')) return null;
    return {
      text: asSentence(body),
      prompt: factPrompt(body),
      command: true,
    };
  }

  const statement = text.match(
    /(?:^|[.!?]\s+)((?:my name is|call me|i prefer)\b[^.!?]*)/i,
  );
  if (statement) {
    const body = statement[1].trim();
    if (body.length < 3 || body.length > 400) return null;
    return {
      text: asSentence(body),
      prompt: factPrompt(body),
      command: false,
    };
  }

  return null;
}

/** Personal questions are answered from durable facts, never saved as research. */
export function isPersonalQuery(input) {
  return /\b(?:my|our) (?:name|preferences?|favou?rite|birthday|address|email|phone|pronouns?)\b|\bcall me\b|\bwho am i\b|\bwhat do i (?:prefer|like)\b/i.test(
    String(input ?? ''),
  );
}

export function isMemoryQuery(input) {
  return /\b(what do you (?:remember|know about me)|what(?:'s| is) in (?:your )?memory|show (?:me )?(?:your )?memor(?:y|ies)|remember anything|do you remember me)\b/i.test(
    String(input ?? ''),
  );
}

function expandContractions(value) {
  return String(value ?? '')
    .replace(/[’]/g, "'")
    .replace(/\bwhat's\b/gi, 'what is')
    .replace(/\bwhats\b/gi, 'what is')
    .replace(/\bwho's\b/gi, 'who is')
    .replace(/\bwhere's\b/gi, 'where is')
    .replace(/\bhow's\b/gi, 'how is')
    .replace(/\bthat's\b/gi, 'that is')
    .replace(/\bit's\b/gi, 'it is')
    .replace(/\bi'm\b/gi, 'i am')
    .replace(/\bi've\b/gi, 'i have')
    .replace(/\bdon't\b/gi, 'do not')
    .replace(/\bdoesn't\b/gi, 'does not')
    .replace(/\bdidn't\b/gi, 'did not')
    .replace(/\bcan't\b/gi, 'cannot')
    .replace(/\bwon't\b/gi, 'will not')
    .replace(/\byou're\b/gi, 'you are')
    .replace(/\bwe're\b/gi, 'we are')
    .replace(/\bthey're\b/gi, 'they are');
}

function tokens(value) {
  return expandContractions(value)
    .toLowerCase()
    .replace(/[^a-z0-9'\s-]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 2 && !STOPWORDS.has(word));
}

function bigrams(wordList) {
  const set = new Set();
  for (let index = 0; index < wordList.length - 1; index += 1) {
    set.add(`${wordList[index]} ${wordList[index + 1]}`);
  }
  return set;
}

/** Rank stored memories against a new question. Returns the closest few. */
export function retrieveMemories(memories, input, limit = 3) {
  const list = Array.isArray(memories) ? memories : [];
  const query = tokens(input);
  if (!list.length || !query.length) return [];
  const querySet = new Set(query);
  const queryBigrams = bigrams(query);

  const scored = list.map((memory, index) => {
    const promptWords = tokens(memory.prompt);
    const textWords = tokens(`${memory.text} ${memory.query}`);
    const promptSet = new Set(promptWords);
    const textSet = new Set(textWords);
    let promptHits = 0;
    let textHits = 0;
    for (const word of querySet) {
      if (promptSet.has(word)) promptHits += 1;
      if (textSet.has(word)) textHits += 1;
    }
    const promptCoverage = promptSet.size ? promptHits / promptSet.size : 0;
    const textCoverage = textSet.size ? textHits / textSet.size : 0;
    const phrase = [...queryBigrams].some((pair) =>
      expandContractions(`${memory.prompt} ${memory.text}`).toLowerCase().includes(pair),
    );
    const recency = index / Math.max(1, list.length) / 100;
    const curated = memory.kind === 'fact' ? 0.08 : 0;
    return {
      memory,
      hits: promptHits + textHits,
      score:
        promptCoverage * 0.58 +
        textCoverage * 0.27 +
        (phrase ? 0.18 : 0) +
        curated +
        recency,
    };
  });

  return scored
    .filter((entry) => entry.hits >= (query.length > 7 ? 2 : 1) && entry.score >= 0.2)
    .sort((left, right) => right.score - left.score)
    .slice(0, Math.max(1, limit))
    .map((entry) => entry.memory);
}

/** A compact document shape the Worker can add to local memory scoring. */
export function memoryDocs(memories) {
  return (Array.isArray(memories) ? memories : []).map((memory) => ({
    prompt: memory.prompt,
    kind: memory.kind === 'research' ? 'research' : 'fact',
    answer:
      memory.text +
      (memory.sources?.length
        ? `\n\nSources: ${memory.sources.join(' ')}`
        : ''),
  }));
}

export function memoryStats(memories) {
  const list = Array.isArray(memories) ? memories : [];
  return {
    total: list.length,
    facts: list.filter((memory) => memory.kind === 'fact').length,
    research: list.filter((memory) => memory.kind === 'research').length,
  };
}

export function formatMemoryRecall(memories) {
  const list = Array.isArray(memories) ? memories : [];
  if (!list.length) {
    return 'I don’t have any device memories yet. Say “remember that…” or let me research something, and I’ll keep it on this device.';
  }
  const shown = list.slice(0, 8);
  const lines = shown.map((memory, index) => {
    const label = memory.kind === 'research' ? 'Research' : 'Fact';
    return `${index + 1}. ${label}: ${memory.text}`;
  });
  const more = list.length > shown.length ? `\n\nThere are ${list.length - shown.length} more in Memory.` : '';
  return `I remember ${list.length} ${list.length === 1 ? 'thing' : 'things'} on this device:\n\n${lines.join('\n')}${more}\n\nYou can inspect, remove or clear them in Memory.`;
}
