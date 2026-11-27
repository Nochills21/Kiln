/**
 * Conversational behavior for Kiln.
 *
 * These replies are deterministic: no model call, no network. They cover the
 * moments that are product character rather than trained recall — openings,
 * small talk, identity, capability, and the questions that need one clarifying
 * answer instead of a guess. The wording lives in personality.js so the voice
 * stays consistent across the chat and builder paths.
 */

import {
  aiIdentityLine,
  appClarifyLine,
  capabilityLine,
  clarifyLine,
  goodbyeLine,
  greetingLine,
  howAreYouLine,
  identityLine,
  noEchoLine,
  switchModelsLine,
  teachLine,
  thanksLine,
} from './personality.js';

function behavior(mode, text) {
  return {
    mode,
    score: 1,
    via: 'behaviour',
    tokens: text.split(/\s+/).filter(Boolean),
    chunks: [text],
  };
}

export function behaviorReply(prompt) {
  const text = String(prompt || '').trim();
  const lower = text.toLowerCase();
  const plain = lower.replace(/[!.?,]+$/g, '').trim();
  if (!text) return null;

  // Openings and small talk are character, not a failed memory lookup.
  if (/^(hi|hello|hey|hiya|yo|sup|howdy|good morning|good afternoon|good evening)(\s+there)?$/.test(plain)) {
    return behavior('recalled', greetingLine());
  }
  if (/^(thanks|thank you|thx|cheers)$/.test(plain)) {
    return behavior('recalled', thanksLine());
  }
  if (/^(how are you|how are you doing|how's it going|hows it going|how are things|what's up|whats up)$/.test(plain)) {
    return behavior('recalled', howAreYouLine());
  }
  if (/^(bye|goodbye|see you|good night|goodnight)$/.test(plain)) {
    return behavior('recalled', goodbyeLine());
  }

  if (/^(who are you|what are you|what is kiln|tell me about yourself)$/.test(plain)) {
    return behavior('explained', identityLine());
  }
  if (
    /^(what can you do|what do you do|how can you help|what can you build|can you build|can you build apps|can you build websites)$/.test(
      plain,
    )
  ) {
    return behavior('explained', capabilityLine());
  }

  // "What happens to the chat when I switch models?" — the transcript stays;
  // only the next reply changes. No teacher is invoked.
  if (
    /\b(switch|switching|changed?|changing)\b/.test(lower) &&
    /\b(model|models|assistant|teacher|tutor)\b/.test(lower) &&
    /\b(chat|conversation|transcript|messages?|history)\b/.test(lower)
  ) {
    return behavior('explained', switchModelsLine());
  }

  // "Should the model ever say it is an AI?" — identity is a product policy.
  if (
    /\b(say|says|tell|claim|pretend|admit)\b/.test(lower) &&
    /\b(ai|artificial intelligence|human)\b/.test(lower) &&
    /\b(model|assistant|kiln|you)\b/.test(lower)
  ) {
    return behavior('explained', aiIdentityLine());
  }

  // A model that echoes the prompt should start with the answer instead.
  if (
    /\b(repeat|repeating|echo|echoing|parrot|restate|restating)\b/.test(lower) &&
    /\b(question|prompt|message)\b/.test(lower) &&
    /\b(model|assistant|reply|answer)\b/.test(lower)
  ) {
    return behavior('explained', noEchoLine());
  }

  // "I need to teach you something" is an invitation, not a web search.
  if (
    /\b(?:teach|show|tell)\s+you\s+something\b/.test(lower) ||
    /\b(?:i\s+(?:need|want|have|got)\s+to|let\s+me|can\s+i|may\s+i)\s+(?:teach|show|tell)\s+you\b/.test(lower)
  ) {
    return behavior('clarify', teachLine());
  }

  // Vague imperative requests get one specific question, not a guess.
  if (
    /^(please\s+)?(make|do|fix|improve|change)\s+(it|this|that)\b/.test(lower) ||
    /^(help me|can you help me|what should i do)\s*[?.!]*$/.test(lower)
  ) {
    return behavior('clarify', clarifyLine());
  }

  // "Build me an app" names no job. Ask which small app, listing the shapes
  // Kiln can actually build instead of inventing one.
  if (
    /^(?:please\s+)?(?:can you\s+|could you\s+)?(?:build|make|create|design)\s+(?:me\s+)?(?:a|an)\s+(?:small\s+|simple\s+|little\s+)?(?:app|application|tool)\s*[.!?]*$/i.test(
      text,
    )
  ) {
    return behavior('clarify', appClarifyLine());
  }

  // "what shall we build" is an invitation to start work, not a lookup. Web
  // research turned it into a pen company and a children's book; ask for the
  // brief instead.
  if (
    /^(?:so\s+|ok(?:ay)?[,!\s]+|alright[,!\s]+|now[,!\s]+)?(?:what\s+(?:shall|should|can|could|will|would)\s+(?:we|i|you)\s+(?:build|make|create|design|work\s+on|do|start|try|ship)|what\s+are\s+we\s+(?:building|making)|what\s+(?:do|would)\s+you\s+(?:want|like)\s+to\s+(?:build|make|create|design))\s*(?:today|next|now|first|again|together|here)?\s*[?.!]*$/i.test(
      text.trim(),
    )
  ) {
    return behavior('clarify', clarifyLine());
  }

  // A build request that named something Kiln has no page template or app for
  // ("build a chat UI", "build a game like snake"). Reaching this point means
  // nothing matched, so answer with what it can actually build instead of the
  // "not trained" miss, which reads as a flat refusal to a build request.
  if (
    /^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+|will\s+you\s+)?(?:build|make|create|design|generate|code)\b/i.test(
      text.trim(),
    )
  ) {
    return behavior('clarify', appClarifyLine());
  }

  return null;
}
