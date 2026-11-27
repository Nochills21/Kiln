export type ProjectRuleSource = 'user' | 'auditor' | 'verifier' | 'build' | 'import';

export interface ProjectRule {
  id: string;
  title: string;
  rule: string;
  mistake: string;
  source: ProjectRuleSource;
  tags: string[];
  occurrences: number;
  createdAt: string;
  updatedAt: string;
  lastSeenAt: string;
}

export interface RememberRuleInput {
  title?: string;
  rule?: string;
  mistake?: string;
  fix?: string;
  correction?: string;
  resolution?: string;
  lesson?: string;
  error?: string;
  signature?: string;
  problem?: string;
  source?: ProjectRuleSource | string;
  tags?: string[] | string;
  occurrences?: number;
}

export interface RememberRuleResult {
  rule: ProjectRule;
  added: boolean;
  merged: boolean;
  total: number;
}

export interface ProjectRulesMemoryOptions {
  cwd?: string;
  root?: string;
  file?: string;
  rulesFile?: string;
  path?: string;
  maxRules?: number;
  maxPromptChars?: number;
  now?: () => Date | number;
}

export declare class ProjectRulesMemory {
  constructor(options?: string | ProjectRulesMemoryOptions);
  readonly path: string;
  readonly rules: ProjectRule[];
  readonly file: string;
  maxRules: number;
  maxPromptChars: number;
  read(): ProjectRule[];
  remember(input: string | RememberRuleInput, context?: Partial<RememberRuleInput>): RememberRuleResult;
  add(input: string | RememberRuleInput, context?: Partial<RememberRuleInput>): RememberRuleResult;
  capture(input: string | RememberRuleInput, context?: Partial<RememberRuleInput>): RememberRuleResult;
  save(): ProjectRule[];
  save(input: string | RememberRuleInput, context?: Partial<RememberRuleInput>): RememberRuleResult;
  addRule(input: string | RememberRuleInput): RememberRuleResult;
  recordMistake(input: string | RememberRuleInput): RememberRuleResult;
  rememberMany(inputs: (string | RememberRuleInput)[]): RememberRuleResult[];
  distillMistakes(inputs: (string | RememberRuleInput)[]): RememberRuleResult[];
  getRules(): ProjectRule[];
  getPrompt(options?: Record<string, unknown>): string;
  rulesForPrompt(options?: Record<string, unknown>): string;
  learn(input: string | RememberRuleInput): RememberRuleResult;
  record(input: string | RememberRuleInput): RememberRuleResult;
  addMistake(input: string | RememberRuleInput): RememberRuleResult;
  distill(input: string | RememberRuleInput): RememberRuleResult;
  write(rules?: ProjectRule[]): ProjectRule[];
  clear(): this;
  relevant(
    query: string,
    options?: { limit?: number; tags?: string[] | string },
  ): ProjectRule[];
  prompt(options?: {
    maxChars?: number;
    maxRules?: number;
    query?: string;
    tags?: string[] | string;
  }): string;
  toPrompt(options?: Record<string, unknown>): string;
}

export declare function readProjectRules(file: string): ProjectRule[];

export declare function parseRules(body: string): ProjectRule[];

export declare function formatRule(rule: ProjectRule): string;

export declare function createProjectRulesMemory(
  options?: string | ProjectRulesMemoryOptions,
): ProjectRulesMemory;

export default ProjectRulesMemory;
