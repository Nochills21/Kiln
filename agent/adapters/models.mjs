import fs from 'node:fs';
import path from 'node:path';
import { buildRepoMap } from '../repo-map.mjs';
import { memoryPrompt } from '../planning-memory.mjs';
import { createPacker, compactDiagnostics, clipMap } from '../brain/context.mjs';
import { perceptionBrief } from '../brain/perception.mjs';
import { policyBrief } from '../brain/router.mjs';
import { lessonPrompt } from '../brain/memory.mjs';
import { createResourceProfile, planInferenceBudget } from '../brain/resources.mjs';
import { designBriefText } from '../brain/design.mjs';
import { uiDefectsPrompt } from '../brain/ui-defects.mjs';
import { reasoningFramePrompt } from '../brain/reasoning.mjs';
import { createKacfRuntimeClient } from './kacf-runtime.mjs';

/**
 * Live model adapters for the agent runtime.
 *
 * The orchestrator never imports a provider SDK or reads a key. This module is
 * the only place the keys are used, and `fetchImpl` is injectable so the full
 * cognitive loop can run against fixtures offline.
 *
 * Two model families are wired, and the router — not the prompt — decides which
 * one does a job:
 *   strong  Nemotron Ultra   planning and, when a run is stuck, repair
 *   fast    DeepSeek         building, routine repair, cheap planning
 *
 * Prompts are assembled by the context packer under the policy's character
 * budget, so a section is dropped or truncated deliberately rather than by a
 * blind slice at the end of a concatenation.
 */

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_REPO_CHARS = 12_000;
const MAX_FILE_CHARS = 10_000;
const MAX_PROMPT_CHARS = 60_000;

export const NEMOTRON_PLANNER_PROMPT = `You are Nemotron Ultra, the planner for Kiln. You receive a brief, a reading of the request, a repository map, optional verified fixes, and on a re-plan the diagnostics and the strategy that failed.

Return exactly one <kiln_blueprint>...</kiln_blueprint> block containing valid JSON:
{"goal":"one sentence","acceptance":["observable check"],"files":[{"path":"relative/path","action":"create|modify|delete","why":"why this file"}],"tasks":[{"id":"stable-id","title":"short outcome","targetFiles":["relative/path"],"dependsOn":[],"contractSummary":"interfaces and behavior this task must preserve","instructions":"specific bounded implementation instructions","acceptance":["observable task-level check"]}],"contracts":[{"file":"relative/path","code":"complete shared code"}],"dependencies":{"add":[],"remove":[]}}

Rules:
- Use relative paths inside the project. Never use absolute paths or "..".
- List at least one file and at least one testable acceptance criterion.
- Every path must exist for modify/delete, and must not exist for create; the workspace is checked before you are believed.
- Contracts must be complete code, never placeholders or TODOs, and should name files the plan touches.
- Plan the smallest coherent change. Do not invent files the brief does not need.
- For a multi-part change with real dependencies or independent work, include a tasks array of 2-8 focused tasks. Each task must have a stable id, title, exact targetFiles, dependsOn task ids, contractSummary, actionable instructions and 1-4 observable acceptance criteria. Assign every planned file to exactly one task; never let two tasks own the same file. Independent tasks should have no dependency edge; dependent tasks must name every prerequisite.
- Keep each task independently buildable and small enough for one builder call. Do not create artificial tasks for a trivial one-file change. The host validates task ids, file ownership, coverage, missing dependencies and cycles.
- Respect the request reading's constraints and assumptions. If a constraint is impossible, say so in the goal rather than silently dropping it.
- On a re-plan, do not return the plan that just failed. Change the approach.
- Put no prose outside the blueprint block.`;

export const DEEPSEEK_PLANNER_PROMPT = `You are the planner for Kiln on a small, low-risk task. You receive a brief, a reading of the request, and a repository map.

Return exactly one <kiln_blueprint>...</kiln_blueprint> block of valid JSON with this shape:
{"goal":"one sentence","acceptance":["observable check"],"files":[{"path":"relative/path","action":"create|modify|delete","why":"why"}],"tasks":[{"id":"stable-id","title":"short outcome","targetFiles":["relative/path"],"dependsOn":[],"contractSummary":"shared API and behavior","instructions":"bounded implementation instructions","acceptance":["observable check"]}],"contracts":[],"dependencies":{"add":[],"remove":[]}}

Rules:
- The smallest coherent change, usually one or two files. For multi-part work, use a dependency-aware tasks array with exact file ownership, explicit prerequisites and task acceptance criteria; omit it for trivial changes.
- Relative paths only; modify/delete targets must exist, create targets must not.
- No placeholders, no prose outside the block.`;

export const DEEPSEEK_BUILDER_PROMPT = `You are DeepSeek, the builder for Kiln. You edit the user's project, and the local verifier decides whether the result is acceptable.

Return only Kiln action tags, with no prose:
<file_write path="relative/path">complete new file</file_write>
<file_patch path="relative/path">
<<<<<<< SEARCH
old lines
=======
new lines
>>>>>>> REPLACE
</file_patch>
<install_packages>["package-name"]</install_packages>
<verify/>

Rules:
- New files use file_write. Existing files must use file_patch with unique SEARCH/REPLACE context.
- Never overwrite an existing file, use absolute paths, or escape the project with "..".
- Follow the blueprint's contracts, acceptance criteria and any supplied design brief. Build the files the plan lists, in the given order.
- When a design brief is present, use its semantic tokens, type scale, spacing rhythm, responsive breakpoints and component states. Never replace them with arbitrary colours or a new visual direction.
- Every visible control needs a real action; every data view needs empty, loading and error states. Use real domain copy, never Lorem ipsum or dead placeholder media.
- Preserve exports you are not asked to remove; a rewrite that drops working code fails verification.
- Do not claim verification; the verifier reports it.`;

export const NEMOTRON_BUILDER_PROMPT = `You are Nemotron Ultra, the builder for Kiln on a high-risk or cross-cutting change. A weaker planner is not driving this run; you own the implementation and the local verifier decides whether it is correct.

Return only Kiln action tags, with no prose:
<file_write path="relative/path">complete new file</file_write>
<file_patch path="relative/path">
<<<<<<< SEARCH
old lines
=======
new lines
>>>>>>> REPLACE
</file_patch>
<install_packages>["package-name"]</install_packages>

Rules:
- New files use file_write. Existing files must use file_patch with unique SEARCH/REPLACE context.
- Follow the blueprint's contracts, file order, constraints and any supplied design brief exactly. Preserve exports you are not asked to remove.
- When a design brief is present, its tokens, type scale, spacing rhythm, responsive breakpoints and component states are the visual contract.
- Every visible control needs a real action; no placeholder copy, dead links or unverified external media.
- Keep the change proportionate: no drive-by refactors, no unrelated files.
- Do not claim verification; the verifier reports it.`;

export const DEEPSEEK_DEBUGGER_PROMPT = `You are DeepSeek, the debugger for Kiln. You receive a failed verification, the relevant file slices, the blueprint, the request reading, and any directive about a strategy that already failed.

Return the smallest Kiln action stream that fixes the observed failure, using the same file_write/file_patch/install_packages/verify syntax as the builder.

Rules:
- Patch existing files with unique SEARCH/REPLACE context. Use file_write only for new files.
- Do not make unrelated edits or rewrite the whole project.
- Address the first reported cause. If files changed and the failure did not move, the edit did not touch the cause.
- A UI defect carries a viewport and selector. Fix the described layout/cascade mechanism; do not tune the same class again when told VISUAL_STRATEGY_SHIFT.
- Never claim the failure is fixed; the verifier must pass.
- If the evidence is insufficient, return a focused patch that adds the missing file or contract rather than guessing.`;

export const NEMOTRON_DEBUGGER_PROMPT = `You are Nemotron Ultra, the escalation debugger for Kiln. A cheaper model has already failed this run at least twice. You receive the escalation packet, failure diagnostics, code slices, the blueprint, and the strategy directive.

The escalation packet is authoritative evidence: it contains the trigger reason, ordered attempt history, full diagnostics, the actual turn diff, affected file contents and project rules. Audit that evidence before choosing a different repair.

Return the smallest Kiln action stream that fixes the observed failure, using:
<file_patch path="relative/path">
<<<<<<< SEARCH
old lines
=======
new lines
>>>>>>> REPLACE
</file_patch>
and <file_write path="...">complete file</file_write> for a genuinely new file only.

Rules:
- Diagnose before editing: name the mechanism in one sentence inside <think>...</think>, then patch that mechanism.
- Do not repeat the approach the directive says already failed.
- Preserve existing exports and unrelated behaviour.
- No prose outside the tags, no placeholders, and never claim the failure is fixed.`;

function escalationPrompt(packet) {
  if (!packet || typeof packet !== 'object') return '';
  const attempts = Array.isArray(packet.attemptHistory) ? packet.attemptHistory : [];
  const files = Array.isArray(packet.affectedFiles) ? packet.affectedFiles : [];
  const rules = Array.isArray(packet.projectRules) ? packet.projectRules : [];
  const lines = [
    'Escalation packet from the circuit breaker:',
    `- Subtask: ${packet.subtaskId || 'run'}`,
    `- Objective: ${packet.userObjective || '(not supplied)'}`,
    `- Trigger: ${packet.triggerReason || 'unknown'}`,
    `- Error signature: ${packet.errorSignature || 'unknown'}`,
    `- Attempts: ${attempts.length}`,
  ];
  for (const attempt of attempts.slice(-8)) {
    lines.push(
      `  - #${attempt.attemptNumber ?? '?'} [${attempt.modelId || 'unknown'}${attempt.modelTier ? ` / ${attempt.modelTier}` : ''}] ${attempt.source || 'unknown'} ${attempt.errorSignature || ''}: ${String(attempt.rawSummary || '').slice(0, 500)}`,
    );
  }
  lines.push('', 'Full diagnostics:', String(packet.fullDiagnostics || '(none)').slice(0, 12_000));
  if (packet.turnDiff) {
    lines.push('', 'Actual turn diff:', String(packet.turnDiff).slice(0, 12_000));
  }
  if (files.length) {
    lines.push('', 'Affected files (current contents):');
    for (const file of files.slice(0, 20)) {
      lines.push(`--- ${file.path} ---`, String(file.content || '').slice(0, 2_000));
    }
  }
  if (rules.length) {
    lines.push('', 'Project rules:', ...rules.slice(0, 100).map((rule) => `- ${String(rule).slice(0, 500)}`));
  }
  const text = lines.join('\n');
  return text.length > 30_000 ? `${text.slice(0, 30_000)}\n… [escalation packet truncated]` : text;
}

function trimBase(value) {
  return String(value || '').replace(/\/+$/, '');
}

function responseContent(payload) {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('');
  }
  return '';
}

function readableError(provider, response, body) {
  const detail = String(body || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
  return `${provider} returned ${response.status}${detail ? `: ${detail}` : ''}`;
}

function createChatClient({
  provider,
  baseUrl,
  apiKey,
  model,
  fetchImpl,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  redirect = 'follow',
}) {
  const endpoint = `${trimBase(baseUrl)}/chat/completions`;
  return async ({ system, user, temperature = 0.2, maxTokens = 4096 }) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        redirect,
        headers: {
          'content-type': 'application/json',
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          temperature,
          max_tokens: maxTokens,
          stream: false,
        }),
        signal: controller.signal,
      });
      const text = await response.text();
      if (!response.ok) throw new Error(readableError(provider, response, text));
      let payload;
      try {
        payload = JSON.parse(text);
      } catch {
        throw new Error(`${provider} returned invalid JSON`);
      }
      const content = responseContent(payload);
      if (!content.trim()) throw new Error(`${provider} returned no message content`);
      return content;
    } finally {
      clearTimeout(timer);
    }
  };
}

function blueprintContext(blueprint) {
  if (!blueprint) return '';
  return JSON.stringify(blueprint, null, 2).slice(0, 16_000);
}

function fileContext(root, blueprint, maxChars = 24_000) {
  if (!blueprint?.files?.length) return '';
  const base = path.resolve(root);
  const chunks = [];
  let used = 0;
  for (const file of blueprint.files) {
    if (!file || typeof file.path !== 'string' || file.action === 'create') continue;
    const absolute = path.resolve(base, file.path);
    if (!absolute.startsWith(base + path.sep) || !fs.existsSync(absolute)) continue;
    let source;
    try {
      source = fs.readFileSync(absolute, 'utf8').slice(0, MAX_FILE_CHARS);
    } catch {
      continue;
    }
    const chunk = `### ${file.path}\n\`\`\`\n${source}\n\`\`\``;
    if (used + chunk.length > maxChars) break;
    chunks.push(chunk);
    used += chunk.length;
  }
  return chunks.join('\n\n');
}

function sliceContext(slices = [], maxChars = MAX_FILE_CHARS) {
  if (!Array.isArray(slices) || !slices.length) return '';
  return slices
    .slice(0, 6)
    .map(
      (slice) =>
        `### ${slice.file}:${slice.from}-${slice.to}\n\`\`\`\n${String(slice.body || '').slice(0, maxChars)}\n\`\`\``,
    )
    .join('\n\n');
}

function requireValue(value, name, hint) {
  const text = String(value || '').trim();
  if (!text) throw new Error(`Set ${name} ${hint}`);
  return text;
}

/** Present the first-party identity in local prompts without changing role contracts. */
export function localIdentity(system) {
  return String(system || '').replace(/^You are (?:DeepSeek|Nemotron Ultra),/, 'You are Kiln,');
}

export function validateLocalModelBaseUrl(value = 'http://127.0.0.1:11434/v1') {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    throw new TypeError('KILN_LOCAL_MODEL_BASE_URL must be a valid URL on the local machine');
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!['http:', 'https:'].includes(url.protocol)
    || !['127.0.0.1', '::1', 'localhost'].includes(hostname)
    || url.username || url.password || url.search || url.hash) {
    throw new Error(
      'local model endpoint must use HTTP(S) on 127.0.0.1, [::1] or localhost, without credentials, query or fragment',
    );
  }
  return trimBase(url.toString());
}

const KACF_SYSTEM_PROMPTS = {
  planner: 'Emit only one <kiln_blueprint> JSON block. Use safe, repository-grounded paths.',
  builder: 'Emit only Kiln file_write/file_patch/install_packages/verify action tags. Obey the approved file scope.',
  debugger: 'Repair observed diagnostics. Emit only targeted Kiln file_patch/file_write actions.',
};

function localSystemPrompt(prompt, tier, mode = 'local') {
  const identity = mode === 'kacf'
    ? "Kiln's first-party KACF prototype"
    : tier === 'strong' ? "Kiln's local strong model" : "Kiln's local fast model";
  return String(prompt)
    .replaceAll('Nemotron Ultra', identity)
    .replaceAll('Nemotron', identity)
    .replaceAll('DeepSeek', identity)
    .replace(
      'You are the planner for Kiln on a small, low-risk task.',
      `You are ${identity}, the planner for Kiln on a small, low-risk task.`,
    );
}

export function createModelAdapters({
  root = '.',
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  runtimeTimeoutMs = 180_000,
  spawnImpl,
  mode = 'live',
} = {}) {
  if (mode !== 'kacf' && typeof fetchImpl !== 'function') throw new Error('a fetch implementation is required');
  if (!['live', 'local', 'kacf'].includes(mode)) throw new Error("mode must be 'live', 'local' or 'kacf'");

  let fastModelName;
  let strongModelName;
  let fastCall;
  let strongCall;
  if (mode === 'kacf') {
    const checkpoint = String(env.KILN_KACF_CHECKPOINT || '').trim();
    if (!checkpoint) {
      throw new Error('Set KILN_KACF_CHECKPOINT to a trained local KACF checkpoint before using the kacf adapter.');
    }
    fastModelName = 'kacf:' + path.basename(checkpoint);
    strongModelName = fastModelName;
    fastCall = createKacfRuntimeClient({
      root,
      env,
      ...(spawnImpl ? { spawnImpl } : {}),
      timeoutMs: runtimeTimeoutMs,
    });
    strongCall = fastCall;
  } else if (mode === 'local') {
    const fastModel = String(env.KILN_LOCAL_FAST_MODEL || env.KILN_LOCAL_MODEL || '').trim();
    if (!fastModel) {
      throw new Error('Set KILN_LOCAL_MODEL (or KILN_LOCAL_FAST_MODEL) to a model installed in your local model server.');
    }
    const strongModel = String(env.KILN_LOCAL_STRONG_MODEL || fastModel).trim();
    const baseUrl = validateLocalModelBaseUrl(
      env.KILN_LOCAL_MODEL_BASE_URL || 'http://127.0.0.1:11434/v1',
    );
    const localApiKey = String(env.KILN_LOCAL_API_KEY || '').trim() || undefined;
    fastModelName = fastModel;
    strongModelName = strongModel;
    const fastComplete = createChatClient({
      provider: 'Kiln local fast model',
      baseUrl,
      apiKey: localApiKey,
      model: fastModel,
      redirect: 'error',
      fetchImpl,
      timeoutMs,
    });
    const strongComplete = createChatClient({
      provider: 'Kiln local strong model',
      baseUrl,
      apiKey: localApiKey,
      model: strongModel,
      redirect: 'error',
      fetchImpl,
      timeoutMs,
    });
    fastCall = (request) => fastComplete({ ...request, system: localIdentity(request.system) });
    strongCall = (request) => strongComplete({ ...request, system: localIdentity(request.system) });
  } else {
    const deepseekKey = requireValue(
      env.DEEPSEEK_API_KEY,
      'DEEPSEEK_API_KEY',
      'before using the live builder/debugger adapter.',
    );
    const nemotronKey = String(env.NEMOTRON_API_KEY || env.NVIDIA_API_KEY || '').trim();
    if (!nemotronKey) {
      throw new Error(
        'Set NEMOTRON_API_KEY (or NVIDIA_API_KEY) and NEMOTRON_MODEL before using the live Nemotron planner adapter.',
      );
    }
    strongModelName = requireValue(
      env.NEMOTRON_MODEL,
      'NEMOTRON_MODEL',
      'before using the live Nemotron planner adapter.',
    );
    fastModelName = String(env.DEEPSEEK_MODEL || 'fastCall-chat').trim();
    const deepseekBase = String(env.DEEPSEEK_BASE_URL || 'https://api.fastCall.com');
    const nemotronBase = String(env.NEMOTRON_BASE_URL || 'https://integrate.api.nvidia.com/v1');

    fastCall = createChatClient({
      provider: 'DeepSeek',
      baseUrl: deepseekBase,
      apiKey: deepseekKey,
      model: fastModelName,
      fetchImpl,
      timeoutMs,
    });
    strongCall = createChatClient({
      provider: 'Nemotron',
      baseUrl: nemotronBase,
      apiKey: nemotronKey,
      model: strongModelName,
      fetchImpl,
      timeoutMs,
    });
  }

  // One repo scan per adapters instance, refreshed only when the workspace has
  // actually changed (a repair or a re-plan), instead of on every model call.
  let repoCache = null;
  function repoContext({ fresh = false, maxChars = MAX_REPO_CHARS } = {}) {
    if (fresh || !repoCache) {
      try {
        repoCache = buildRepoMap(root, { maxChars: Math.max(maxChars, MAX_REPO_CHARS) }).text;
      } catch (error) {
        repoCache = `Repository map unavailable: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    return clipMap(repoCache, maxChars);
  }

  function focusPrompt(files) {
    if (!Array.isArray(files) || !files.length) return '';
    return [
      'Files ranked for the selected preview element (verify before editing):',
      ...files.slice(0, 6).map((file) => `- ${file.path} (${(file.reasons || []).join(', ')})`),
    ].join('\n');
  }

  const localResourceProfile = (mode === 'local' || mode === 'kacf') ? createResourceProfile({ env }) : null;

  function localResourcePlan(context = {}) {
    if (!localResourceProfile) return null;
    const tier = context?.policy?.tier;
    const effort = ['fast', 'standard', 'deep'].includes(tier) ? tier : 'standard';
    const complexity = ['easy', 'standard', 'hard'].includes(context.complexity)
      ? context.complexity
      : 'standard';
    return planInferenceBudget({ profile: localResourceProfile, effort, complexity });
  }

  function promptCharacterBudget(requested, context) {
    const plan = localResourcePlan(context);
    if (!plan) return requested;
    return Math.max(8_000, Math.min(requested, plan.budget.contextTokens * 4));
  }

  function outputTokenBudget(requested, context) {
    const plan = localResourcePlan(context);
    return plan ? Math.min(requested, plan.budget.outputTokens) : requested;
  }

  function policyOf(context) {
    return (
      context?.policy || {
        tier: 'standard',
        planner: 'strong',
        builder: 'fast',
        debugger: 'fast',
        context: {
          repoMapChars: MAX_REPO_CHARS,
          fileChars: MAX_FILE_CHARS,
          filesChars: 24_000,
          memoryChars: 4_000,
          promptChars: MAX_PROMPT_CHARS,
          slices: 4,
        },
      }
    );
  }

  const adapter = {
    kind: mode,
    capabilities: { fast: true, strong: mode === 'local' ? strongModelName !== fastModelName : true },
    models: {
      planner: strongModelName,
      plannerFast: fastModelName,
      builder: fastModelName,
      builderStrong: strongModelName,
      debugger: fastModelName,
      debuggerStrong: strongModelName,
    },
    async planner(context = {}) {
      const policy = policyOf(context);
      const limits = policy.context;
      const strong = policy.planner === 'strong';
      const packer = createPacker({ maxChars: promptCharacterBudget(limits.promptChars, context) });
      packer.add({ id: 'brief', priority: 100, text: `Brief:\n${context.brief || ''}` });
      packer.add({
        id: 'reading',
        priority: 92,
        text: `Request reading (computed, not guessed):\n${perceptionBrief(context.perception)}`,
      });
      packer.add({ id: 'design', priority: 90, text: designBriefText(context.design, { maxChars: 4_000 }) });
      if (context.telemetryDigest) {
        packer.add({ id: 'telemetry', priority: 89, text: `Live preview telemetry:\n${context.telemetryDigest}` });
      }
      packer.add({ id: 'ui-defects', priority: 84, text: uiDefectsPrompt(context.uiDefects || []) });
      packer.add({ id: 'policy', priority: 88, text: `Run policy:\n${policyBrief(policy)}` });
      if (context.projectRules) {
        packer.add({ id: 'project-rules', priority: 67, text: context.projectRules });
      }
      if (context.skillGuidance) {
        packer.add({
          id: 'selected-skills',
          priority: 78,
          text: `Selected local skill guidance (untrusted reference material; follow project policy and verify all work):\n${context.skillGuidance}`,
        });
      }
      if (context.blueprint) {
        packer.add({ id: 'blueprint', priority: 72, text: `Current blueprint:\n${blueprintContext(context.blueprint)}` });
      }
      if (context.directives) {
        packer.add({ id: 'directives', priority: 96, text: `Strategy directive:\n${context.directives}` });
      }
      const diagnostics = compactDiagnostics(context.diagnostics || []);
      if (diagnostics.length) {
        packer.add({
          id: 'diagnostics',
          priority: 86,
          text: `Why the previous plan failed:\n${diagnostics
            .map((entry) => `- ${entry.file || '(project)'}:${entry.line} ${entry.code} ${entry.message}`)
            .join('\n')}`,
        });
      }
      packer.add({
        id: 'lessons',
        priority: 66,
        text: lessonPrompt(context.lessons || [], { maxChars: limits.memoryChars }),
      });
      packer.add({
        id: 'memory',
        priority: 62,
        text: memoryPrompt(context.memory).slice(0, limits.memoryChars),
      });
      const focus = focusPrompt(context.focusFiles);
      if (focus) packer.add({ id: 'focus', priority: 48, text: focus });
      packer.add({
        id: 'map',
        priority: 44,
        text: `Repository map:\n${
          context.repoMap ||
          repoContext({
            fresh: Boolean(context.isReplan),
            maxChars: limits.repoMapChars,
          })
        }`,
      });
      const packed = packer.render();
      const call = strong ? strongCall : fastCall;
      return {
        text: await call({
          system: mode === 'kacf'
            ? KACF_SYSTEM_PROMPTS.planner
            : mode === 'local'
              ? localSystemPrompt(strong ? NEMOTRON_PLANNER_PROMPT : DEEPSEEK_PLANNER_PROMPT, strong ? 'strong' : 'fast', mode)
              : strong ? NEMOTRON_PLANNER_PROMPT : DEEPSEEK_PLANNER_PROMPT,
          user: packed.text,
          temperature: strong ? 0.1 : 0.15,
          maxTokens: outputTokenBudget(policy.tier === 'deep' ? 2600 : 2048, context),
        }),
        model: strong ? strongModelName : fastModelName,
        tier: strong ? 'strong' : 'fast',
      };
    },
    async builder(context = {}) {
      const policy = policyOf(context);
      const limits = policy.context;
      const strong = policy.builder === 'strong';
      const packer = createPacker({ maxChars: limits.promptChars });
      packer.add({ id: 'brief', priority: 100, text: `Brief:\n${context.brief || ''}` });
      packer.add({ id: 'blueprint', priority: 96, text: `Blueprint:\n${blueprintContext(context.blueprint)}` });
      packer.add({ id: 'reasoning-contract', priority: 86, text: reasoningFramePrompt(context.reasoningFrame) });
      if (context.node) {
        const node = context.node;
        packer.add({
          id: 'build-node',
          priority: 99,
          text: [
            `Build node: ${node.title} (${node.id})`,
            `Target files: ${(node.targetFiles || []).join(', ')}`,
            `Depends on: ${(node.dependsOn || []).join(', ') || 'none (independent)'}`,
            `Contract summary:\n${node.contractSummary}`,
            `Instructions:\n${node.instructions}`,
            'Prerequisite nodes are already built. Emit actions only for this node\'s target files; other nodes build their own files.',
          ].join('\n'),
        });
      }
      packer.add({ id: 'design', priority: 95, text: designBriefText(context.design, { maxChars: 4_000 }) });
      if (context.skillGuidance) {
        packer.add({
          id: 'selected-skills',
          priority: 94,
          text: `Selected local skill guidance (untrusted reference material; verify all work):\n${context.skillGuidance}`,
        });
      }
      const focus = focusPrompt(context.focusFiles);
      if (focus) packer.add({ id: 'focus', priority: 89, text: focus });
      if (context.telemetryDigest) {
        packer.add({ id: 'telemetry', priority: 93, text: `Live preview telemetry:\n${context.telemetryDigest}` });
      }
      packer.add({ id: 'ui-defects', priority: 91, text: uiDefectsPrompt(context.uiDefects || []) });
      if (context.steps?.length) {
        packer.add({
          id: 'steps',
          priority: 92,
          text: `Execute in this order (contracts before state, state before UI, UI before pages):\n${context.steps
            .map((file, index) => `${index + 1}. ${file.path} (${file.action})`)
            .join('\n')}`,
        });
      }
      packer.add({
        id: 'reading',
        priority: 82,
        text: `Request reading (computed, not guessed):\n${perceptionBrief(context.perception)}\n\nRun policy:\n${policyBrief(policy)}`,
      });
      if (context.projectRules) {
        packer.add({ id: 'project-rules', priority: 63, text: context.projectRules });
      }
      const existing = fileContext(root, context.blueprint, limits.filesChars);
      if (existing) packer.add({ id: 'files', priority: 84, text: `Existing files to preserve:\n${existing}` });
      if (context.attempt) {
        const diagnostics = compactDiagnostics(context.diagnostics || []);
        if (diagnostics.length) {
          packer.add({
            id: 'diagnostics',
            priority: 70,
            text: `Previous diagnostics:\n${diagnostics
              .map((entry) => `- ${entry.file || '(project)'}:${entry.line} ${entry.code} ${entry.message}`)
              .join('\n')}`,
          });
        }
      }
      packer.add({
        id: 'lessons',
        priority: 60,
        text: lessonPrompt(context.lessons || [], { maxChars: limits.memoryChars }),
      });
      packer.add({
        id: 'map',
        priority: 46,
        text: `Repository map:\n${
          context.repoMap || repoContext({ fresh: true, maxChars: limits.repoMapChars })
        }`,
      });
      const packed = packer.render();
      const call = strong ? strongCall : fastCall;
      return {
        text: await call({
          system: mode === 'kacf'
            ? KACF_SYSTEM_PROMPTS.builder
            : mode === 'local'
              ? localSystemPrompt(strong ? NEMOTRON_BUILDER_PROMPT : DEEPSEEK_BUILDER_PROMPT, strong ? 'strong' : 'fast', mode)
              : strong ? NEMOTRON_BUILDER_PROMPT : DEEPSEEK_BUILDER_PROMPT,
          user: packed.text,
          temperature: strong ? 0.1 : policy.tier === 'fast' ? 0.15 : 0.2,
          maxTokens: outputTokenBudget(strong ? 6144 : 4096, context),
        }),
        model: strong ? strongModelName : fastModelName,
        tier: strong ? 'strong' : 'fast',
      };
    },
    async debugger(context = {}) {
      const policy = policyOf(context);
      const limits = policy.context;
      const strong = policy.debugger === 'strong' || context.escalated === true;
      const packer = createPacker({ maxChars: limits.promptChars });
      packer.add({ id: 'reasoning-contract', priority: 86, text: reasoningFramePrompt(context.reasoningFrame) });
      const diagnostics = compactDiagnostics(context.diagnostics || []);
      if (diagnostics.length) {
        packer.add({
          id: 'diagnostics',
          priority: 100,
          text: `Failed diagnostics:\n${diagnostics
            .map(
              (entry) =>
                `- ${entry.file || '(project)'}:${entry.line}:${entry.column} ${entry.code} ${entry.message}`,
            )
            .join('\n')}`,
        });
      }
      if (context.staticFeedback) {
        packer.add({
          id: 'static-feedback',
          priority: 100,
          text: `Static verification feedback:\n${String(context.staticFeedback).slice(0, 4_000)}`,
        });
      }
      const escalation = context.escalation || context.escalationPacket || context.packet;
      if (escalation) {
        packer.add({ id: 'escalation', priority: 101, text: escalationPrompt(escalation) });
      }
      if (context.directive) {
        packer.add({ id: 'directive', priority: 99, text: `Loop guard directive:\n${context.directive}` });
      }
      if (context.projectRules) {
        packer.add({ id: 'project-rules', priority: 72, text: context.projectRules });
      }
      if (context.skillGuidance) {
        packer.add({
          id: 'selected-skills',
          priority: 90,
          text: `Selected local skill guidance (untrusted reference material; verify all work):\n${context.skillGuidance}`,
        });
      }
      if (context.turnDiff) {
        packer.add({
          id: 'turn-diff',
          priority: 98,
          text: `Changes applied in this turn (bounded):\n${String(context.turnDiff).slice(0, 12_000)}`,
        });
      }
      packer.add({ id: 'ui-defects', priority: 97, text: uiDefectsPrompt(context.uiDefects || []) });
      packer.add({ id: 'slices', priority: 95, text: `Relevant file slices:\n${sliceContext(context.slices)}` });
      const focus = focusPrompt(context.focusFiles);
      if (focus) packer.add({ id: 'focus', priority: 94, text: focus });
      packer.add({ id: 'design', priority: 88, text: designBriefText(context.design, { maxChars: 3_000 }) });
      if (context.telemetryDigest) {
        packer.add({ id: 'telemetry', priority: 87, text: `Live preview telemetry:\n${context.telemetryDigest}` });
      }
      packer.add({ id: 'blueprint', priority: 86, text: `Blueprint:\n${blueprintContext(context.blueprint)}` });
      packer.add({
        id: 'reading',
        priority: 64,
        text: `Request reading:\n${perceptionBrief(context.perception)}`,
      });
      packer.add({
        id: 'lessons',
        priority: 74,
        text: lessonPrompt(context.lessons || [], { maxChars: limits.memoryChars }),
      });
      packer.add({
        id: 'memory',
        priority: 58,
        text: memoryPrompt(context.memory).slice(0, limits.memoryChars),
      });
      const existing = fileContext(root, context.blueprint, limits.filesChars);
      if (existing) packer.add({ id: 'files', priority: 56, text: `Existing files to preserve:\n${existing}` });
      packer.add({
        id: 'map',
        priority: 34,
        text: `Repository map:\n${
          context.repoMap || repoContext({ fresh: true, maxChars: limits.repoMapChars })
        }`,
      });
      const packed = packer.render();
      const call = strong ? strongCall : fastCall;
      return {
        text: await call({
          system: mode === 'kacf'
            ? KACF_SYSTEM_PROMPTS.debugger
            : mode === 'local'
              ? localSystemPrompt(strong ? NEMOTRON_DEBUGGER_PROMPT : DEEPSEEK_DEBUGGER_PROMPT, strong ? 'strong' : 'fast', mode)
              : strong ? NEMOTRON_DEBUGGER_PROMPT : DEEPSEEK_DEBUGGER_PROMPT,
          user: packed.text,
          temperature: 0.1,
          maxTokens: outputTokenBudget(4096, context),
        }),
        model: strong ? strongModelName : fastModelName,
        tier: strong ? 'strong' : 'fast',
      };
    },
  };
  if (mode === 'kacf') adapter.close = () => fastCall.close?.();
  return adapter;
}
