export interface SourceTagPosition {
  file: string;
  line: number;
  col: number;
}

export interface SourceTransformOptions {
  filename?: string;
  root?: string;
  sourceMap?: boolean;
}

export interface SourceTransformResult {
  code: string;
  // A MagicString source map, or null when sourceMap is false.
  map: any;
  tags: SourceTagPosition[];
  tagged: number;
}

export interface KilnSourceTagPluginOptions {
  root?: string;
  include?: RegExp;
  exclude?: RegExp;
}

export interface KilnSourceTagPlugin {
  name: string;
  enforce: 'pre';
  apply: 'serve';
  configResolved(config: { root?: string; command?: string }): void;
  transform(
    code: string,
    id: string,
  ): { code: string; map: any } | null;
}

export declare function transformJsxSource(
  code: string,
  options?: SourceTransformOptions,
): SourceTransformResult | null;

export declare function kilnSourceTagPlugin(
  options?: KilnSourceTagPluginOptions,
): KilnSourceTagPlugin;

export default kilnSourceTagPlugin;
