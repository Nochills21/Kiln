/**
 * Adaptive inference budgets: simple chat gets a small budget; coding and
 * reasoning tasks get more tokens and context. Pure functions (Worker-safe).
 */

export const TASK_BUDGETS = Object.freeze({
  chat: { maxTokens: 512, temperature: 0.7, contextTokens: 4096 },
  explain: { maxTokens: 1024, temperature: 0.5, contextTokens: 6144 },
  code: { maxTokens: 2048, temperature: 0.2, contextTokens: 8192 },
  reasoning: { maxTokens: 3072, temperature: 0.3, contextTokens: 12288 },
  build: { maxTokens: 3072, temperature: 0.2, contextTokens: 16384 },
});

const CODE_PATTERN = /```|\b(?:function|class|const|let|import|export|npm|git|error|stack trace|typescript|javascript|python|sql|regex|refactor|debug|fix the bug|failing test|repository)\b/i;
const BUILD_PATTERN = /\b(?:build|create|website|web app|application|landing page)\b/i;
const REASONING_PATTERN = /\b(?:prove|derive|step by step|calculate|solve|why does|analy[sz]e|logic|theorem|hypothesi)/i;
const EXPLAIN_PATTERN = /\b(?:explain|describe|compare|summari[sz]e|teach me|how does)\b/i;

/** Pick a task class from the latest user message. */
export function classifyTask(messages = []) {
  const lastUser = [...messages].reverse().find((turn) => turn?.role === 'user');
  const text = typeof lastUser?.content === 'string' ? lastUser.content : '';
  if (BUILD_PATTERN.test(text)) return 'build';
  if (CODE_PATTERN.test(text)) return 'code';
  if (REASONING_PATTERN.test(text) || /[-+*/^=]\s*\d|\d\s*[-+*/^=]/.test(text)) return 'reasoning';
  if (EXPLAIN_PATTERN.test(text)) return 'explain';
  return 'chat';
}

function boundedInt(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

/** Budget for a conversation, with optional env overrides. */
export function budgetFor(messages, env = {}) {
  const task = classifyTask(messages);
  const base = TASK_BUDGETS[task];
  return {
    task,
    maxTokens: boundedInt(env?.KILN_RUNTIME_MAX_TOKENS, base.maxTokens, 16, 16384),
    temperature: base.temperature,
    contextTokens: boundedInt(env?.KILN_RUNTIME_CONTEXT_TOKENS, base.contextTokens, 512, 131072),
  };
}
