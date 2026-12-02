/** Explicit experiment only; does not change the application's default model source. */
import { ensureEnglishCtcModel } from '../packages/materials/src/english-ctc.js';
const [cacheDir, python] = process.argv.slice(2);
if (!cacheDir || !python) throw new Error('ISOLATED_CACHE PYTHON');
const controller = new AbortController();
process.once('SIGINT', () => controller.abort());
const start = performance.now();
const path = await ensureEnglishCtcModel(
  { cacheDir, prepareFromPublicFp32: true, quantizePython: python },
  controller.signal,
  (label, completed, total) =>
    console.log(
      JSON.stringify({ label, completed, total, seconds: (performance.now() - start) / 1000 }),
    ),
);
console.log(JSON.stringify({ modelPath: path, seconds: (performance.now() - start) / 1000 }));
