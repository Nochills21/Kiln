/**
 * Typed entry point for the AST repo-map indexer.
 *
 * The Node agent runs plain ESM, so the implementation lives in
 * `repo-map.mjs` and its declarations in `repo-map.d.mts`. Re-exporting keeps
 * one runtime copy instead of letting a second parser drift.
 */

export { default } from './repo-map.mjs';

export {
  REPO_MAP_LANGUAGES,
  REPO_MAP_LOCKFILES,
  REPO_MAP_SKIP_DIRS,
  RepoMapIndexer,
  createRepoMapIndexer,
} from './repo-map.mjs';

export type {
  FileExport,
  FileExportKind,
  FileImport,
  FileSymbolSummary,
  RenderRepoMapOptions,
  RepoMapIndexError,
  RepoMapIndexStats,
  RepoMapIndexerOptions,
  RepoMapLanguage,
  RepoMapRenderResult,
  RepoMapSnapshot,
} from './repo-map.mjs';
