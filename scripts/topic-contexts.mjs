/**
 * The contexts each topic is paired with to make a teaching instance.
 *
 * Web and app topics share BUILD_CONTEXTS. Chat topics use CHAT_CONTEXTS. Both
 * the grower and the coverage report build instance keys as
 * `${topic}${context}`, so these lists are the single source for both. A change
 * here therefore reaches the queue and the report together instead of letting
 * one silently drift from the other.
 *
 * Changing a context string renames its instance keys, which invalidates the
 * matching entries in .kiln/grow-*.json and makes those instances look
 * uncovered. Treat every list as append-only unless re-teaching is intended.
 * The first 24 build contexts are the original web list, so existing web keys
 * stay valid; later contexts are additive.
 */

export const TOPIC_CONTEXTS = [
  '',
  ' for a small business website',
  ' in a React app',
  ' in a Next.js app',
  ' on mobile screens',
  ' for an admin dashboard',
  ' in a checkout flow',
  ' for a marketing landing page',
  ' in a design system',
  ' for accessibility',
  ' with performance in mind',
  ' in a legacy codebase',
  ' for a blog',
  ' on a slow connection',
  ' with TypeScript',
  ' in a form with many fields',
  ' for a portfolio site',
  ' in a single-page app',
  ' on a large data table',
  ' for an e-commerce catalogue',
  ' when the page must work offline',
  ' for international users',
  ' in an app that is already live',
  ' when the team is small',
];

/** Additional contexts for application-development topics. Append-only. */
export const APP_CONTEXTS = [
  ' with a signed-in user',
  ' when the data must sync offline',
  ' with a small backend',
  ' for a paid plan',
  ' when the app already has users',
  ' with a mobile web client',
  ' for an internal admin tool',
  ' when the team ships daily',
];

/** Contexts for general conversation and everyday-assistance topics. Append-only. */
export const CHAT_CONTEXTS = [
  '',
  ' for a coworker',
  ' for a client',
  ' when the reader is busy',
  ' when the user is upset',
  ' for someone new to the topic',
  ' in a short reply',
  ' in a warm tone',
  ' in a formal tone',
  ' when the details are unclear',
  ' with a tight deadline',
  ' for a small team',
  ' for a large audience',
  ' when the stakes are low',
  ' when the stakes are high',
  ' on a phone',
  ' in a follow-up message',
  ' when saying no',
  ' when giving feedback',
  ' when asking for help',
  ' for an international audience',
  ' when the user is in a hurry',
  ' when the topic is sensitive',
  ' when the answer must stay brief',
];

/** Web topics use the original list plus the app contexts. */
export const BUILD_CONTEXTS = [...TOPIC_CONTEXTS, ...APP_CONTEXTS];
