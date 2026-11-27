/**
 * The agent's control flow, owned by code.
 *
 * Every phase the cognitive runtime may enter is listed here, and every legal
 * transition is a table entry rather than an `if` a model could talk around.
 * The models never decide retry limits, phase order or budgets; they are asked
 * for judgement inside a phase that the machine has already entered.
 *
 *   perceive -> route -> recall -> plan -> execute -> verify
 *                  verify -> heal -> verify
 *                  verify -> plan (re-plan, bounded)
 *                  verify -> synthesize (green or out of budget)
 *                  synthesize -> done | failed
 *
 * A phase cap is kept as a structural backstop: even a bug in a loop guard
 * cannot make the runtime run forever.
 */

export const STATES = [
  'perceive',
  'route',
  'recall',
  'plan',
  'execute',
  'verify',
  'heal',
  'synthesize',
  'done',
  'failed',
];

// Any active phase may end the run through `synthesize`: that is the failure
// exit that still produces an honest report instead of a thrown error.
export const TRANSITIONS = Object.freeze({
  perceive: Object.freeze(['route', 'synthesize']),
  route: Object.freeze(['recall', 'synthesize']),
  recall: Object.freeze(['plan', 'synthesize']),
  plan: Object.freeze(['execute', 'synthesize']),
  execute: Object.freeze(['verify', 'synthesize']),
  verify: Object.freeze(['synthesize', 'heal', 'plan']),
  heal: Object.freeze(['verify', 'synthesize']),
  synthesize: Object.freeze(['done', 'failed']),
  done: Object.freeze([]),
  failed: Object.freeze([]),
});

export class TransitionError extends Error {
  constructor(from, to) {
    super(`illegal transition: ${from} -> ${to}`);
    this.name = 'TransitionError';
    this.from = from;
    this.to = to;
  }
}

/** True when `to` is an allowed successor of `from`. */
export function canTransition(from, to) {
  return Array.isArray(TRANSITIONS[from]) && TRANSITIONS[from].includes(to);
}

/**
 * A bounded machine. `maxPhases` counts phase entries, so a re-plan or a heal
 * spends budget. The orchestrator also has semantic caps (attempts, replans,
 * model calls); this one only guarantees termination.
 */
export function createMachine({ maxPhases = 60 } = {}) {
  if (!Number.isInteger(maxPhases) || maxPhases < 1) {
    throw new Error('maxPhases must be a positive integer');
  }
  const history = [];
  let state = null;

  const machine = {
    get state() {
      return state;
    },
    get history() {
      return [...history];
    },
    get exhausted() {
      return history.length >= maxPhases;
    },
    /** Enter the first phase. */
    start(phase = 'perceive') {
      if (state !== null) throw new TransitionError('(start)', phase);
      if (!STATES.includes(phase)) throw new TransitionError('(start)', phase);
      state = phase;
      history.push(phase);
      return state;
    },
    /** Enter `next`, refusing anything the table does not allow. */
    enter(next) {
      if (state === null) throw new TransitionError('(start)', next);
      if (!canTransition(state, next)) throw new TransitionError(state, next);
      if (history.length >= maxPhases) {
        throw new Error(`phase budget exhausted after ${history.length} phases`);
      }
      state = next;
      history.push(next);
      return state;
    },
    /** Match an event against a predicate over the current state. */
    is(...phases) {
      return phases.includes(state);
    },
  };

  return machine;
}

/** Describe the machine for a prompt or a report without exposing internals. */
export function describeMachine() {
  return STATES.filter((state) => TRANSITIONS[state].length).map(
    (state) => `${state} -> ${TRANSITIONS[state].join(' | ')}`,
  );
}
