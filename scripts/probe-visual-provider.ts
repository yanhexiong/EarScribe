/** Explicit, bounded diagnostics. Logs only status/timing/counts, never upstream bodies or keys. */
import { parseArgs } from 'node:util';
import { mkdir, mkdtemp, copyFile, chmod, rm, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { dataDirectory, resolveFeatureModel } from '@listening/runtime';
import { resolveProviderEndpoint } from '@listening/providers';
const { values } = parseArgs({
  options: {
    image: { type: 'string' },
    output: { type: 'string' },
    yes: { type: 'boolean' },
    minutes: { type: 'string', default: '120' },
    'interval-minutes': { type: 'string', default: '15' },
  },
});
if (!values.image || !values.output) throw new Error('--image CROP.jpg --output DIR [--yes]');
const duration = Number(values.minutes) * 60000,
  interval = Number(values['interval-minutes']) * 60000;
if (!(duration > 0 && duration <= 7200000 && interval >= 60000))
  throw new Error('Duration must be <=120 minutes and interval >=1 minute');
const plan = {
  maximumRounds: Math.ceil(duration / interval),
  requestsPerRound: 2,
  imagesPerRound: 1,
  intervalMs: interval,
  durationMs: duration,
};
console.log(JSON.stringify(plan));
if (values.yes) {
  await mkdir(values.output, { recursive: true });
  await writeFile(join(values.output, 'plan.json'), JSON.stringify(plan, null, 2), { flag: 'wx' });
  const bytes = await readFile(values.image);
  const entries: Record<string, unknown>[] = [];
  const start = Date.now();
  let state = 'waiting';
  const save = () =>
    writeFile(
      join(values.output!, 'probes.json'),
      JSON.stringify(
        {
          state,
          startedAt: new Date(start).toISOString(),
          requests: entries.length,
          images: entries.filter((e) => e.mode === 'image').length,
          entries,
        },
        null,
        2,
      ),
    );
  for (let round = 0; round < plan.maximumRounds; round++) {
    const scheduled = start + round * interval;
    if (scheduled >= start + duration) break;
    if (Date.now() < scheduled) await delay(scheduled - Date.now());
    if (Date.now() >= start + duration) break;
    const scratch = await mkdtemp(join(tmpdir(), 'listening-health-probe-'));
    let config;
    try {
      await copyFile(join(dataDirectory(), 'secrets.json'), join(scratch, 'secrets.json'));
      await chmod(join(scratch, 'secrets.json'), 0o600);
      config = resolveFeatureModel(scratch, 'subtitleVision').legacyConfig;
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
    const pair = [];
    for (const mode of ['text', 'image']) {
      const begun = performance.now();
      const entry: Record<string, unknown> = {
        round,
        mode,
        startedAt: new Date().toISOString(),
        status: null,
        valid: false,
      };
      entries.push(entry);
      await save();
      try {
        const response = await fetch(resolveProviderEndpoint(config!.baseURL, 'chat/completions'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + config!.apiKey,
          },
          body: JSON.stringify({
            model: config!.model,
            messages: [
              {
                role: 'user',
                content:
                  mode === 'text'
                    ? 'Reply only OK.'
                    : [
                        { type: 'text', text: 'Can you see this image? Reply only OK.' },
                        {
                          type: 'image_url',
                          image_url: { url: 'data:image/jpeg;base64,' + bytes.toString('base64') },
                        },
                      ],
              },
            ],
          }),
          signal: AbortSignal.timeout(Math.min(90000, Math.max(1, start + duration - Date.now()))),
        });
        entry.status = response.status;
        entry.server = response.headers.get('server') === 'cloudflare' ? 'cloudflare' : null;
        if (response.ok) {
          const data = await response.json();
          entry.valid =
            typeof data?.choices?.[0]?.message?.content === 'string' &&
            data.choices[0].message.content.length > 0;
        } else await response.body?.cancel();
      } catch {
        entry.error = 'request_or_response_failure';
      }
      entry.milliseconds = performance.now() - begun;
      pair.push(entry);
      await save();
      console.log(JSON.stringify(entry));
    }
    if (pair.every((e) => e.status === 200 && e.valid)) {
      state = 'healthy';
      await save();
      break;
    }
    if (pair.some((e) => [400, 401, 403, 404].includes(Number(e.status)))) {
      state = 'configuration_or_request_failure';
      await save();
      break;
    }
  }
  if (state === 'waiting') state = 'unavailable_after_window';
  await save();
  console.log(
    JSON.stringify({
      state,
      requests: entries.length,
      images: entries.filter((e) => e.mode === 'image').length,
    }),
  );
}
