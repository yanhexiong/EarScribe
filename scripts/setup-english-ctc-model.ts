/** Same first-use installer as worker, callable explicitly without user data or providers. */
import { ensureEnglishCtcModel } from '../packages/materials/src/english-ctc.js';
const controller = new AbortController();
process.once('SIGINT', () => controller.abort());
const started = performance.now();
try {
  const path = await ensureEnglishCtcModel(
    { cacheDir: process.argv[2] },
    controller.signal,
    (label) =>
      console.log(
        JSON.stringify({ progress: label, elapsedSeconds: (performance.now() - started) / 1000 }),
      ),
  );
  console.log(JSON.stringify({ modelPath: path, seconds: (performance.now() - started) / 1000 }));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Model setup failed');
  process.exitCode = 1;
}
