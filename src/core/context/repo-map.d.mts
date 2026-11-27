export type RepoMapLanguage = 'typescript' | 'tsx' | 'javascript' | 'python' | 'css';

export type FileExportKind =
  | 'component'
  | 'function'
  | 'class'
  | 'interface'
  | 'type'
  | 'const'
  | 'route';

export interface FileImport {
  /** Raw import specifier, exactly as written in the source. */
  source: string;
  /** Resolved workspace-relative file path, or null for external/unresolved. */
  resolvedPath: string | null;
  specifiers: string[];
}

export interface FileExport {
  kind: FileExportKind;
  name: string;
  /** Compact declaration header, e.g. `export function Button(props: ButtonProps)`. */
  signature: string;
  /** One-based source line. */
  line: number;
}

export interface FileSymbolSummary {
  /** POSIX path relative to the indexed workspace root. */
  path: string;
  /** SHA-256 hex digest of the file contents. */
  contentHash: string;
  mtimeMs: number;
  imports: FileImport[];
  exports: FileExport[];
}

export interface RepoMapIndexerOptions {
  root?: string | URL;
  maxFiles?: number;
  maxBytes?: number;
  maxChars?: number;
  /** Directory containing the tree-sitter grammar `.wasm` files. */
  wasmDirectory?: string;
  wasmDir?: string;
  useGitignore?: boolean;
  gitignore?: boolean;
  aliases?: Record<string, string>;
  ignore?: Array<string | RegExp>;
  /** Optional persisted cache path, relative to the root. */
  cacheFile?: string;
  cache?: boolean;
  persistCache?: boolean;
}

export interface RepoMapIndexStats {
  files: number;
  parsed: number;
  reused: number;
  removed: number;
  skipped: number;
  errors: number;
  durationMs: number;
  truncated: boolean;
}

export interface RepoMapIndexError {
  path: string;
  message: string;
}

export interface RepoMapSnapshot {
  root: string;
  files: FileSymbolSummary[];
  stats: RepoMapIndexStats;
  errors: RepoMapIndexError[];
}

export interface RenderRepoMapOptions {
  maxChars?: number;
  maxExports?: number;
  includeImports?: boolean;
}

export interface RepoMapRenderResult {
  text: string;
  shown: number;
  used: number;
}

export declare class RepoMapIndexer {
  constructor(root?: string | URL, options?: RepoMapIndexerOptions);
  constructor(options?: RepoMapIndexerOptions);
  readonly root: string;
  readonly maxFiles: number;
  readonly maxBytes: number;
  readonly maxChars: number;
  readonly wasmDirectory: string | null;
  readonly useGitignore: boolean;
  readonly aliases: Record<string, string>;
  readonly cacheFile: string | null;
  readonly persistCache: boolean;
  readonly errors: RepoMapIndexError[];
  stats: RepoMapIndexStats;
  get size(): number;
  get files(): FileSymbolSummary[];
  get summaries(): FileSymbolSummary[];
  get paths(): string[];
  has(pathname: string): boolean;
  get(pathname: string): FileSymbolSummary | null;
  getFile(pathname: string): FileSymbolSummary | null;
  getSummary(pathname: string): FileSymbolSummary | null;
  getFileSummary(pathname: string): FileSymbolSummary | null;
  summaryFor(pathname: string): FileSymbolSummary | null;
  static create(rootOrOptions?: string | URL | RepoMapIndexerOptions, maybeOptions?: RepoMapIndexerOptions): RepoMapIndexer;
  initialize(): Promise<this>;
  index(): Promise<this>;
  indexAll(): Promise<this>;
  build(): Promise<this>;
  scan(): Promise<this>;
  indexRepository(): Promise<this>;
  buildIndex(): Promise<this>;
  indexFile(pathname: string): Promise<FileSymbolSummary | null>;
  updateFile(pathname: string): Promise<FileSymbolSummary | null>;
  invalidate(pathname: string): Promise<this>;
  removeFile(pathname: string): boolean;
  refresh(paths?: string[]): Promise<this>;
  remove(pathname: string): boolean;
  render(options?: RenderRepoMapOptions): string;
  renderMap(options?: RenderRepoMapOptions): RepoMapRenderResult;
  skeleton(pathname?: string | null, options?: RenderRepoMapOptions): string;
  renderSkeleton(pathname?: string | null, options?: RenderRepoMapOptions): string;
  toSkeleton(pathname?: string | null, options?: RenderRepoMapOptions): string;
  toPrompt(options?: RenderRepoMapOptions & { paths?: string[] | null }): string;
  toMarkdown(options?: RenderRepoMapOptions): string;
  findSymbol(name: string): Array<{ path: string; kind: FileExportKind; name: string; signature: string; line: number }>;
  dependencies(pathname: string): string[];
  dependents(pathname: string): string[];
  snapshot(): RepoMapSnapshot;
  dispose(): void;
}

export declare function createRepoMapIndexer(
  rootOrOptions?: string | URL | RepoMapIndexerOptions,
  maybeOptions?: RepoMapIndexerOptions,
): RepoMapIndexer;

export declare const REPO_MAP_LANGUAGES: readonly RepoMapLanguage[];
export declare const REPO_MAP_SKIP_DIRS: readonly string[];
export declare const REPO_MAP_LOCKFILES: readonly string[];
export default RepoMapIndexer;
