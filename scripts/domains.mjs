/**
 * Shared domain definitions for Kiln's chat and web/app corpus.
 *
 * Web topics keep their original instance keys so existing grower state stays
 * valid. App and chat keys are prefixed, which keeps every source's resume
 * state unambiguous when the same topic text appears in more than one bank.
 */

import fs from 'node:fs';
import path from 'node:path';
import { BUILD_CONTEXTS, CHAT_CONTEXTS } from './topic-contexts.mjs';

export const DOMAINS = {
  web: {
    label: 'web development',
    bank: 'topics-web.json',
    contexts: BUILD_CONTEXTS,
    prefix: '',
  },
  app: {
    label: 'web application development',
    bank: 'topics-app.json',
    contexts: BUILD_CONTEXTS,
    prefix: 'app::',
  },
  chat: {
    label: 'general conversation and everyday assistance',
    bank: 'topics-chat.json',
    contexts: CHAT_CONTEXTS,
    prefix: 'chat::',
  },
};

export const DOMAIN_ORDER = ['web', 'app', 'chat'];
export const BUILD_DOMAINS = ['web', 'app'];

/** The corpus-level group a domain belongs to. */
export function domainGroup(domain) {
  return domain === 'chat' ? 'chat' : 'build';
}

export function instanceKey(domain, text) {
  return `${DOMAINS[domain].prefix}${text}`;
}

export function readBank(root, domain) {
  const definition = DOMAINS[domain];
  if (!definition) throw new Error(`unknown domain: ${domain}`);
  const file = path.join(root, 'model', definition.bank);
  const body = JSON.parse(fs.readFileSync(file, 'utf8'));
  const topics = Array.isArray(body) ? body : body?.topics;
  if (!Array.isArray(topics)) throw new Error(`${definition.bank} has no topics array`);
  return topics;
}

/** Every teaching instance in the selected domains, in bank order. */
export function allInstances(root, domains = DOMAIN_ORDER) {
  const selected = new Set(domains);
  const instances = [];
  for (const domain of DOMAIN_ORDER) {
    if (!selected.has(domain)) continue;
    const topics = readBank(root, domain);
    const contexts = DOMAINS[domain].contexts;
    for (const topic of topics) {
      for (const context of contexts) {
        const text = `${topic}${context}`;
        instances.push({ domain, topic, context, text, key: instanceKey(domain, text) });
      }
    }
  }
  return instances;
}

/**
 * Strong build vocabulary. A pair that explicitly carries a domain is always
 * trusted; this heuristic only classifies pairs added before domains existed.
 */
const BUILD_TERMS =
  /\b(html|css|javascript|typescript|react|next\.?js|vue|svelte|angular|node\.?js|browser|dom|api|http|https|url|uri|json|xml|sql|database|server|frontend|front-end|backend|back-end|web app|web page|website|responsive|accessib\w*|aria|semantic|layout|component|tailwind|bootstrap|npm|yarn|pnpm|vite|webpack|deploy\w*|seo|sitemap|robots\.txt|cache|caching|cdn|cookie|session|oauth|cors|csrf|csp|xss|router|routing|css grid|flexbox|hydration|bundle|tree shaking|service worker|pwa|websocket|web socket|canvas|webgl|svg|font|viewport|core web vitals|lighthouse|git|repo|repository|code|programming|developer|framework|library|debug|bug|algorithm|compiler|ui|ux|app)\b/i;

/** Classify one corpus pair into web, app or chat. */
export function classifyPair(pair) {
  if (pair?.domain && DOMAINS[pair.domain]) return pair.domain;
  const text = `${pair?.prompt || ''} ${pair?.answer || ''}`;
  return BUILD_TERMS.test(text) ? 'web' : 'chat';
}

/** Count pairs by domain, and by the chat/build split the product asks for. */
export function summarizeCorpus(corpus) {
  const counts = { web: 0, app: 0, chat: 0 };
  let explicit = 0;
  let inferred = 0;
  for (const pair of corpus) {
    const domain = classifyPair(pair);
    counts[domain] += 1;
    if (pair?.domain && DOMAINS[pair.domain]) explicit += 1;
    else inferred += 1;
  }
  const total = corpus.length;
  const build = counts.web + counts.app;
  const share = (value) => (total ? Number((value / total).toFixed(4)) : 0);
  return {
    total,
    counts,
    build,
    chat: counts.chat,
    explicit,
    inferred,
    shares: { build: share(build), chat: share(counts.chat), web: share(counts.web), app: share(counts.app) },
  };
}

/**
 * Validate the banks can carry the target. This checks authored structure, not
 * the corpus: it catches empty banks, duplicate topics, and a bank that is too
 * small to reach its share of the target.
 */
export function validateBanks(root, target = 20_000) {
  const errors = [];
  const warnings = [];
  const seen = new Map();
  const banks = {};

  for (const domain of DOMAIN_ORDER) {
    let topics;
    try {
      topics = readBank(root, domain);
    } catch (error) {
      errors.push(`${domain}: ${error.message}`);
      continue;
    }
    let blank = 0;
    for (const topic of topics) {
      const text = String(topic || '').trim();
      if (!text) {
        blank += 1;
        continue;
      }
      if (text.length > 200) errors.push(`${domain}: topic exceeds 200 characters: ${text.slice(0, 60)}...`);
      const key = text.toLowerCase().replace(/\s+/g, ' ');
      if (seen.has(key)) errors.push(`duplicate topic in ${domain} and ${seen.get(key)}: ${text}`);
      else seen.set(key, domain);
    }
    if (!topics.length) errors.push(`${domain}: bank is empty`);
    if (blank) errors.push(`${domain}: ${blank} blank topic(s)`);
    const contexts = DOMAINS[domain].contexts;
    if (!contexts.length) errors.push(`${domain}: no contexts`);
    if (new Set(contexts).size !== contexts.length) errors.push(`${domain}: duplicate context(s)`);
    const instances = topics.length * contexts.length;
    const minimum = Math.ceil(target * 0.05);
    if (instances < minimum) {
      errors.push(`${domain}: ${instances} instances is below the ${minimum} needed to carry a 5% share of ${target}`);
    }
    banks[domain] = { topics: topics.length, contexts: contexts.length, instances };
  }

  const totalInstances = Object.values(banks).reduce((sum, bank) => sum + bank.instances, 0);
  if (totalInstances < target) {
    errors.push(`banks provide ${totalInstances} instances, below the target of ${target}`);
  }
  if (target >= 20_000 && Object.keys(banks).length === DOMAIN_ORDER.length) {
    for (const domain of DOMAIN_ORDER) {
      if (banks[domain].instances < 1_000) warnings.push(`${domain} has only ${banks[domain].instances} instances`);
    }
  }

  return { errors, warnings, banks, totalInstances };
}
