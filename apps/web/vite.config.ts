import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { listeningCopy } from './build/localize.ts';

const publicShell = [
  'manifest.webmanifest',
  'manifest.zh-CN.webmanifest',
  'favicon.ico',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

function appShellCache(): Plugin {
  return {
    name: 'listening-offline-shell',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const source = readFileSync(new URL('./build/sw-source.js', import.meta.url), 'utf8');
      const generated = Object.entries(bundle).filter(
        ([file, entry]) => entry.type === 'chunk' || file.endsWith('.css') || file === 'index.html',
      );
      const revision = createHash('sha256').update(source);
      for (const [name, asset] of generated) {
        revision.update(name);
        revision.update(asset.type === 'chunk' ? asset.code : asset.source);
      }
      for (const file of publicShell)
        revision.update(readFileSync(new URL('./public/' + file, import.meta.url)));
      const files = [
        ...new Set([
          '/index.html',
          ...generated.map(([file]) => '/' + file),
          ...publicShell.map((file) => '/' + file),
        ]),
      ];
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: `const CACHE_NAME = ${JSON.stringify('listening-shell-' + revision.digest('hex').slice(0, 16))};\nconst SHELL_FILES = ${JSON.stringify(files)};\n${source}`,
      });
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [listeningCopy(), react(), appShellCache()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: false,
    proxy: { '/api': 'http://127.0.0.1:4317' },
  },
  resolve: {
    alias: {
      '@listening/domain/audio-playback': fileURLToPath(
        new URL('../../packages/domain/src/audio-playback.ts', import.meta.url),
      ),
      '@listening/contracts': fileURLToPath(
        new URL('../../packages/contracts/src/index.ts', import.meta.url),
      ),
    },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
