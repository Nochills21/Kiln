import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { transformJsxSource } from '../src/core/preview/jsx-source-plugin';

/**
 * Injects __kiln_preview_bridge.js into a generated app's HTML.
 *
 * - dev: serves the bridge from middleware at /__kiln_preview_bridge.js
 * - build: emits the bridge asset and adds a script tag to index.html
 *
 * The generated app's source files are never modified. Add this plugin to the
 * generated app's Vite config; the Kiln workspace itself uses the bridge inline
 * for srcdoc previews.
 */
export interface KilnPreviewBridgeOptions {
  bridgePath?: string;
  emitAsset?: boolean;
}

export function kilnPreviewBridgePlugin(options: KilnPreviewBridgeOptions = {}): Plugin {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const bridgePath = options.bridgePath || path.resolve(here, '../public/__kiln_preview_bridge.js');
  let bridge = '';
  let root = process.cwd();
  let serve = false;

  const load = () => {
    if (!bridge) bridge = fs.readFileSync(bridgePath, 'utf8');
    return bridge;
  };

  return {
    name: 'kiln-preview-bridge',
    enforce: 'pre',
    configResolved(config) {
      root = config.root || root;
      serve = config.command === 'serve';
      load();
    },
    transform(code, id) {
      // Source markers exist only while serving; a production build must never
      // gain dev-only attributes or source-map columns.
      if (!serve || process.env.NODE_ENV === 'production') return null;
      const filename = String(id || '').split('?')[0];
      if (!filename || filename.includes('node_modules')) return null;
      if (!['.jsx', '.tsx'].includes(path.extname(filename))) return null;
      try {
        const result = transformJsxSource(code, { filename, root, sourceMap: true });
        if (!result || !result.tagged) return null;
        return { code: result.code, map: result.map };
      } catch {
        return null;
      }
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = (request.url || '').split('?')[0];
        if (pathname !== '/__kiln_preview_bridge.js') {
          next();
          return;
        }
        response.setHeader('content-type', 'text/javascript; charset=utf-8');
        response.setHeader('cache-control', 'no-store');
        response.end(load());
      });
    },
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        if (html.includes('__kiln_preview_bridge') || html.includes('data-kiln-preview-bridge')) {
          return html;
        }
        return [
          {
            tag: 'script',
            attrs: {
              src: '/__kiln_preview_bridge.js',
              'data-kiln-preview-bridge': 'true',
            },
            injectTo: 'head-prepend',
          },
        ];
      },
    },
    generateBundle() {
      if (options.emitAsset === false) return;
      this.emitFile({
        type: 'asset',
        fileName: '__kiln_preview_bridge.js',
        source: load(),
      });
    },
  };
}
