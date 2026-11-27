/**
 * Research becomes a lesson only when the answer is worth repeating.
 *
 * The private research service composes answers from page prose. Some are
 * solid; others are ledes, live-blog recaps, flattened tables or a bare link
 * fragment. This module strips the research scaffold from the good ones and
 * sends the rest back to the transcript without teaching them to the model.
 */

import { isPersonalQuery } from './device-memory.js';

export const MIN_RESEARCH_LESSON_CHARS = 180;
export const MAX_RESEARCH_LESSON_CHARS = 2200;

// The private answerer introduces extractive answers in its own voice.
const RESEARCH_OPENER =
  /^(?:I (?:read|checked|looked at)\b[\s\S]*?:\s*|From the search results:\s*)/i;

// A page lede describes what the article will cover; it is not the answer.
const ARTICLE_LEDE =
  /^(?:(?:A|An|This)\s+(?:look at|guide to|practical guide to|comprehensive guide to|complete guide to|detailed guide to|quick guide to|helpful guide to|guide|article|post|tutorial|page))\b[\s\S]*?[.!?](?=\s|$)\s*/i;

const CHROME =
  /\b(?:key events?|recapped|opening summary|thanks for tuning in|all for today|live updates?|follow us|subscribe|advertisement|cookies?|table of contents|min(?:ute)? read|sign in|home\/learn|share this|read more|all rights reserved)\b/i;

// A comparison table read as a line of text loses its columns and headers.
const FLATTENED_TABLE =
  /\b(?:Feature|Criteria|Option)\b[^.!?]{0,120}\b(?:Bun|Node(?:\.js)?|Engine|Pros|Cons|Price|License)\b/i;

const HOW_TO = /^(?:how (?:do|can|should|would) (?:i|we|you)|how to)\b/i;
const TECHNICAL_ACTION =
  /\b(?:configure|configuring|install|installing|set ?up|deploy|deploying|create|creating|enable|enabling|connect|connecting|add|adding|run|running|build|building|use|using)\b/i;

const CODE = /```[\s\S]*?```|`[^`\n]+`/;
const NUMBERED_STEP = /(?:^|\n)\s*\d+[.)]\s+\S/g;

function hasActionableDetail(text) {
  if (CODE.test(text)) return true;
  return (text.match(NUMBERED_STEP) || []).length >= 2;
}

function hasPublicCitation(citations) {
  return (
    Array.isArray(citations) &&
    citations.some((citation) => /^https?:\/\//i.test(String(citation?.url || '')))
  );
}

/** Removes the answerer's framing, citation markers and source chrome. */
export function adaptResearchAnswer(answer) {
  let text = String(answer ?? '').trim();
  if (!text) return '';

  text = text
    .replace(RESEARCH_OPENER, '')
    .replace(ARTICLE_LEDE, '')
    .replace(/\n\s*Sources?:\s*(?:\[\d+\]\s*)*$/i, '')
    // Keep array indexes in code: only markers preceded by whitespace are
    // research citations.
    .replace(/\s\[\d+\](?!\()/g, ' ')
    // The article lede can take its citation with it, leaving the marker at
    // the start of the answer.
    .replace(/^(?:\[\d+\]\s+)+/, '')
    .trim();

  // Do not leave dangling punctuation where a citation or lede was removed.
  text = text.replace(/^[\s,;:—–-]+/, '').trim();
  if (!text.includes('```')) text = text.replace(/[ \t]{2,}/g, ' ');
  return text;
}

/**
 * Returns a clean prompt/answer pair when the research answer passes the
 * lesson gate, otherwise null. The prompt is the real question; the answer is
 * the researched prose without the private answerer's scaffold.
 */
export function researchLesson({ query, answer, citations } = {}) {
  const prompt = String(query ?? '').trim();
  const text = adaptResearchAnswer(answer);
  if (!prompt || !text || isPersonalQuery(prompt)) return null;
  if (text.length < MIN_RESEARCH_LESSON_CHARS || text.length > MAX_RESEARCH_LESSON_CHARS) {
    return null;
  }
  if (!hasPublicCitation(citations)) return null;

  // Live-blog navigation, sign-offs and article furniture are not knowledge.
  if (CHROME.test(text)) return null;

  // A flattened table is a broken answer, not a compact one.
  if (FLATTENED_TABLE.test(text)) return null;

  // Extraction can fuse words at block boundaries: "theWrangler",
  // "handlerthat". Ignore code because camelCase is legitimate there.
  const prose = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]+`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ');
  if (/\b[a-z]{2,}[A-Z][a-z]{2,}\b/.test(prose)) return null;

  // A how-to without a command, code block or numbered steps has lost the
  // part that makes it actionable.
  if (HOW_TO.test(prompt) && TECHNICAL_ACTION.test(prompt) && !hasActionableDetail(text)) {
    return null;
  }

  const sentences = text.split(/(?<=[.!?])\s+/).filter((sentence) => sentence.length >= 20);
  if (sentences.length < 2 && !CODE.test(text)) return null;

  return { user: prompt, assistant: text };
}
