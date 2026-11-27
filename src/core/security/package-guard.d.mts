export type PackageDecision = 'allow' | 'warn_confirm' | 'block';

export interface PackageAuditResult {
  packageName: string;
  requestedVersion: string;
  decision: PackageDecision;
  reasons: string[];
  latestVersion?: string;
  weeklyDownloads?: number;
  createdDaysAgo?: number;
  typosquatTarget?: string;
  peerWarnings: string[];
  /** Present when an already-installed package was not audited. */
  skipped?: boolean;
}

export interface ParsedPackageSpec {
  name: string;
  version: string | null;
  local?: boolean;
  alias?: boolean;
  invalid?: boolean;
}

export interface ParsedInstallCommand {
  manager: 'npm' | 'pnpm' | 'yarn' | 'bun';
  subcommand: string;
  flags: string[];
  spec: ParsedPackageSpec[];
  saveDev: boolean;
  saveExact: boolean;
  global: boolean;
  workspace: string | null;
}

export interface SkippedPackage {
  packageName: string;
  reason: string;
}

export interface PackageInstallSummary {
  applicable: boolean;
  command: string;
  ok: boolean;
  decision: PackageDecision;
  requiresConfirmation: boolean;
  parsers: ParsedInstallCommand[];
  packages: PackageAuditResult[];
  allowed: PackageAuditResult[];
  warnings: PackageAuditResult[];
  blocked: PackageAuditResult[];
  skipped: SkippedPackage[];
  reasons: string[];
  confirmations: { packageName: string; reasons: string[] }[];
}

export interface PackageInstallGuardOptions {
  cwd?: string;
  packageJson?: Record<string, unknown> | null;
  packageJsonPath?: string;
  fetchImpl?: typeof fetch;
  fetch?: typeof fetch;
  registryUrl?: string;
  downloadsUrl?: string;
  timeoutMs?: number;
  now?: () => number;
  minAgeDays?: number;
  minWeeklyDownloads?: number;
  blockAgeDays?: number;
  blockDownloads?: number;
  popularPackages?: string[];
}

export declare const POPULAR_PACKAGES: string[];

export declare function parseInstallCommands(command: string): ParsedInstallCommand[];

export declare function parseInstallCommand(command: string): ParsedInstallCommand | null;

export declare function isPackageInstallCommand(command: string): boolean;

export declare class PackageInstallBlockedError extends Error {
  code: 'PACKAGE_INSTALL_BLOCKED';
  summary: PackageInstallSummary;
  results: PackageAuditResult[];
}

export declare class PackageInstallGuard {
  constructor(options?: PackageInstallGuardOptions);
  cwd: string;
  registryUrl: string;
  downloadsUrl: string;
  timeoutMs: number;
  clearCache(): this;
  packageVersions(): Record<string, string>;
  peerCandidates(): Set<string>;
  auditPackage(
    packageName: string,
    requestedVersion?: string | null,
    context?: {
      installed?: string;
      projectVersions?: Record<string, string>;
      forceMajor?: boolean;
    },
  ): Promise<PackageAuditResult>;
  auditCommand(command: string, context?: Record<string, unknown>): Promise<PackageInstallSummary>;
  check(command: string, context?: Record<string, unknown>): Promise<PackageInstallSummary>;
  guard(command: string, context?: Record<string, unknown>): Promise<PackageInstallSummary>;
  guardCommand(command: string, context?: Record<string, unknown>): Promise<PackageInstallSummary>;
  audit(command: string, context?: Record<string, unknown>): Promise<PackageInstallSummary>;
  checkInstall(command: string, context?: Record<string, unknown>): Promise<PackageInstallSummary>;
  evaluate(command: string, context?: Record<string, unknown>): Promise<PackageInstallSummary>;
  assertSafe(command: string, context?: Record<string, unknown>): Promise<PackageInstallSummary>;
}

export declare function createPackageInstallGuard(
  options?: PackageInstallGuardOptions,
): PackageInstallGuard;

export declare function auditInstallCommand(
  command: string,
  options?: PackageInstallGuardOptions,
): Promise<PackageInstallSummary>;

export default PackageInstallGuard;
