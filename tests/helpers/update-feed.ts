import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import type { Distribution } from '@listening/contracts';
import { AppUpdates } from '../../packages/runtime/src/app-updates';
export const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
export async function updateFixture(mode: Distribution) {
  const dir = mkdtempSync(join(tmpdir(), 'earscribe-feed-'));
  const edition = mode === 'web' ? 'web' : 'windows',
    version = '0.2.0',
    tag = (edition === 'web' ? 'web-v' : 'v') + version;
  const bytes = Buffer.alloc(2_000_000, 42);
  const asset = {
    kind: edition === 'web' ? 'web-tar-gz' : 'nsis',
    name: edition === 'web' ? 'earscribe-web-0.2.0.tar.gz' : 'EarScribe_0.2.0_x64-setup.exe',
    sha256: digest(bytes),
    sizeBytes: bytes.length,
  };
  const identity = { schemaVersion: 1, version, tag, edition, channel: 'stable' };
  const manifest = {
    ...identity,
    publicCommit: 'a'.repeat(40),
    assets: [asset],
    signature: null,
    notesMarkdown:
      '### Release highlights\n\n- **Transcripts** retain their revision history.\n- Improved audio playback and keyboard navigation.\n\nManage update preferences in `Settings`.',
  };
  const behavior = {
    corrupt: false,
    rate: 0,
    delay: 0,
    missing: false,
    badManifest: false,
    etagHits: 0,
    hits: 0,
  };
  let clock = Date.UTC(2026, 11, 3);
  const server = createServer(async (req, res) => {
    behavior.hits++;
    const url = req.url ?? '';
    if (behavior.rate) {
      res.writeHead(behavior.rate, { 'Retry-After': '90' }).end();
      return;
    }
    if (url.includes('/updates/')) {
      if (behavior.missing || url.endsWith('preview.json')) {
        res.writeHead(404).end();
        return;
      }
      if (req.headers['if-none-match'] === '"pointer"') {
        behavior.etagHits++;
        res.writeHead(304).end();
        return;
      }
      res.setHeader('ETag', '"pointer"');
      res.end(
        JSON.stringify({
          ...identity,
          publishedAt: '2026-12-03T00:00:00Z',
          manifestSha256: digest(JSON.stringify(manifest)),
        }),
      );
      return;
    }
    if (url.includes('/repos/')) {
      res.end(
        JSON.stringify([
          {
            tag_name: tag,
            body: 'Legacy release notes',
            published_at: '2026-12-03T00:00:00Z',
            draft: false,
            prerelease: false,
            assets: [],
          },
        ]),
      );
      return;
    }
    if (url.endsWith('latest.json')) {
      res.end(behavior.badManifest ? '{}' : JSON.stringify(manifest));
      return;
    }
    res.setHeader('Content-Length', bytes.length);
    for (let offset = 0; offset < bytes.length && !res.destroyed; offset += 50000) {
      res.write(behavior.corrupt ? Buffer.alloc(50000) : bytes.subarray(offset, offset + 50000));
      if (behavior.delay) await delay(behavior.delay);
    }
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const requests: string[] = [];
  const make = () =>
    new AppUpdates({
      dir,
      stateDir: dir,
      stage: dir,
      mode,
      now: () => clock,
      random: () => 0,
      fetch: (url, init) => {
        requests.push(url);
        const parsed = new URL(url);
        return fetch(origin + parsed.pathname + parsed.search, init);
      },
    });
  const service = make();
  return {
    service,
    make,
    requests,
    tag,
    asset,
    manifest,
    behavior,
    dir,
    advance: (ms: number) => {
      clock += ms;
    },
    async close() {
      await service.cancel();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
