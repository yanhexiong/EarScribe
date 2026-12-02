/** Existing Echogarden VAD engines, CPU only, no Python or user provider configuration. */
import { detectVoiceActivity } from 'echogarden';
import { writeFile } from 'node:fs/promises';
const [audio, output] = process.argv.slice(2);
if (!audio || !output)
  throw new Error('Usage: node scripts/audit-client-vad.mjs AUDIO.wav OUTPUT.json');
const report = {};
for (const engine of ['webrtc', 'silero']) {
  const start = performance.now();
  try {
    const r = await detectVoiceActivity(
      audio,
      { engine, silero: { frameDuration: 30, provider: 'cpu' }, webrtc: { frameDuration: 30 } },
      { logLevel: 'warning' },
    );
    const regions = [];
    for (const s of r.timeline) {
      const startMs = s.startTime * 1000,
        endMs = s.endTime * 1000;
      const previous = regions.at(-1);
      if (previous && startMs - previous.endMs < 200) previous.endMs = endMs;
      else regions.push({ startMs, endMs });
    }
    report[engine] = { seconds: (performance.now() - start) / 1000, regions };
  } catch (error) {
    report[engine] = { seconds: (performance.now() - start) / 1000, error: String(error) };
  }
  await writeFile(output, JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify({ engine, ...report[engine], regions: report[engine].regions?.length }),
  );
}
