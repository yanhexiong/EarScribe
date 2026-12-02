import { defineConfig } from 'tsup';
import { getTargetEvidenceAnalyzerVersion } from './packages/runtime/src/target-evidence-version.mjs';

export default defineConfig({
  entry: { server: 'apps/server/src/main.ts', worker: 'apps/worker/src/main.ts' },
  format: ['esm'],
  platform: 'node',
  removeNodeProtocol: false,
  target: 'node24',
  outDir: 'dist',
  sourcemap: true,
  clean: true,
  splitting: false,
  noExternal: [/^@listening\//],
  define: {
    __LISTENING_TARGET_EVIDENCE_ANALYZER_VERSION__: JSON.stringify(
      getTargetEvidenceAnalyzerVersion(),
    ),
  },
});
