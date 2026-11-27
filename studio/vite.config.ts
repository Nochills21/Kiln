import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root,
  publicDir: false,
  plugins: [react()],
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
    'process.env': JSON.stringify({ NODE_ENV: 'production' }),
  },
  build: {
    outDir: path.resolve(root, '../public/preview'),
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: path.resolve(root, 'src/mount.tsx'),
      formats: ['es'],
      fileName: 'kiln-preview',
      cssFileName: 'kiln-preview',
    },
    rollupOptions: {
      output: {
        assetFileNames: (asset) =>
          asset.name?.endsWith('.css') ? 'kiln-preview.css' : 'assets/[name]-[hash][extname]',
      },
    },
  },
});
