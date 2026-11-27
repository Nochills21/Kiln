export {
  PackageInstallBlockedError,
  PackageInstallGuard as default,
  PackageInstallGuard,
  POPULAR_PACKAGES,
  auditInstallCommand,
  createPackageInstallGuard,
  isPackageInstallCommand,
  parseInstallCommand,
  parseInstallCommands,
} from './package-guard.mjs';

export type {
  PackageAuditResult,
  PackageDecision,
  PackageInstallGuardOptions,
  PackageInstallSummary,
  ParsedInstallCommand,
  ParsedPackageSpec,
  SkippedPackage,
} from './package-guard.mjs';
