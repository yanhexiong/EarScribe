/** CPU-only Silero 6.x ONNX benchmark, using the official state/context protocol.
 * https://github.com/snakers4/silero-vad/blob/master/src/silero_vad/utils_vad.py
 * No Python runtime, remote API, fitted time shift, or model download in this command.
 */
import { createRequire } from 'node:module';
import { writeFile, stat } from 'node:fs/promises';
import { ensureRawAudio } from 'echogarden/dist/audio/AudioUtilities.js';
const require = createRequire(import.meta.resolve('echogarden'));
const { InferenceSession, Tensor } = require('onnxruntime-node');
const [audio, model, output] = process.argv.slice(2);
if (!audio || !model || !output)
  throw new Error('Usage: node scripts/audit-silero-onnx.mjs AUDIO.wav SILERO6.onnx OUTPUT.json');
const started = performance.now();
const raw = await ensureRawAudio(audio, 16000, 1, { logLevel: 'warning' });
const samples = raw.audioChannels[0];
const session = await InferenceSession.create(model, {
  executionProviders: ['cpu'],
  intraOpNumThreads: 1,
  interOpNumThreads: 1,
});
let state = new Tensor('float32', new Float32Array(256), [2, 1, 128]),
  context = new Float32Array(64);
const probabilities = [];
for (let offset = 0; offset < samples.length; offset += 512) {
  const frame = new Float32Array(576);
  frame.set(context);
  frame.set(samples.subarray(offset, offset + 512), 64);
  const feeds = { input: new Tensor('float32', frame, [1, 576]), state };
  if (session.inputNames.includes('sr'))
    feeds.sr = new Tensor('int64', BigInt64Array.from([16000n]), []);
  const r = await session.run(feeds);
  state = r.stateN;
  context = frame.slice(-64);
  probabilities.push(r.output.data[0]);
}
const regions = [];
let start = null,
  silence = null;
for (let i = 0; i < probabilities.length; i++) {
  const at = i * 32,
    p = probabilities[i];
  if (p >= 0.5) {
    silence = null;
    if (start == null) start = at;
  }
  if (p < 0.35 && start != null) {
    silence ??= at;
    if (at - silence >= 200) {
      if (silence - start >= 100) regions.push({ startMs: start, endMs: silence });
      start = null;
      silence = null;
    }
  }
}
if (start != null && samples.length / 16 - start >= 100)
  regions.push({ startMs: start, endMs: samples.length / 16 });
const report = {
  engine: 'Silero 6.2.3 ONNX CPU',
  threads: 1,
  seconds: (performance.now() - started) / 1000,
  modelBytes: (await stat(model)).size,
  regions,
};
await session.release();
await writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ...report, regions: regions.length }));
