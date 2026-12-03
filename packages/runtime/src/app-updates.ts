import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  unlinkSync,
} from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { ZodError } from 'zod';
import {
  compareVersions,
  releaseAsset,
  updatePreferences,
  manifestSchema,
  pointerSchema,
  type Distribution,
  type UpdateStatus,
  type UpdatePreferences,
} from '@listening/contracts';
import {
  discover,
  UpdateFailure,
  updateTransport,
  type FeedCache,
  type Discovery,
  type UpdateTransport,
} from './update-feed.js';
import project from '../../../package.json' with { type: 'json' };

export const buildVersion = project.version;
type Options = {
  dir: string;
  stateDir: string;
  mode: Distribution;
  stage?: string;
  fetch?: UpdateTransport;
  now?: () => number;
  random?: () => number;
};
const DAY = 86_400_000;
export class AppUpdates {
  readonly status: UpdateStatus;
  private discovery: Discovery | null = null;
  private cache: FeedCache = {};
  private backoff = 0;
  private attempted = 0;
  private flight: Promise<UpdateStatus> | null = null;
  private controller: AbortController | null = null;
  private transfer: Promise<void> | null = null;
  private now: () => number;
  private file: string;
  constructor(private options: Options) {
    this.now = options.now ?? Date.now;
    this.file = join(
      options.stateDir,
      'updates-' + (options.mode === 'web' ? 'web' : 'windows') + '.json',
    );
    this.status = {
      version: buildVersion,
      mode: options.mode,
      phase: 'idle',
      lastCheck: 0,
      nextCheck: 0,
      preferences: {
        autoCheck: options.mode !== 'web',
        includePrerelease: false,
        downloadMirror: null,
        skippedVersion: null,
        snoozedUntil: null,
      },
      candidate: null,
      error: null,
      downloaded: 0,
      bytesPerSecond: 0,
    };
    if (existsSync(this.file))
      try {
        const s = JSON.parse(readFileSync(this.file, 'utf8'));
        this.status.preferences = updatePreferences.parse(s.preferences);
        this.attempted = Number(s.attempted) || 0;
        this.backoff = Number(s.backoff) || 0;
        this.status.lastCheck = Number(s.lastCheck) || 0;
        this.status.nextCheck = Number(s.nextCheck) || 0;
        this.cache = s.cache ?? {};
        if (s.discovery?.pointer && s.discovery?.manifest) {
          const pointer = pointerSchema.parse(s.discovery.pointer),
            manifest = manifestSchema.parse(s.discovery.manifest);
          if (manifest.tag === pointer.tag && manifest.edition === this.edition)
            this.accept({ pointer, manifest });
        } else if (s.discovery?.legacy) {
          const legacy = s.discovery.legacy;
          if (
            typeof legacy.version === 'string' &&
            legacy.tag === (this.edition === 'web' ? 'web-v' : 'v') + legacy.version
          )
            this.accept({ pointer: null, manifest: null, legacy });
        }
      } catch {
        /* A damaged cache is disposable. */
      }
  }
  private get edition() {
    return this.options.mode === 'web' ? 'web' : 'windows';
  }
  private save() {
    const { preferences, lastCheck, nextCheck } = this.status;
    mkdirSync(this.options.stateDir, { recursive: true });
    const tmp = this.file + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(
        tmp,
        JSON.stringify({
          preferences,
          lastCheck,
          nextCheck,
          attempted: this.attempted,
          backoff: this.backoff,
          cache: this.cache,
          discovery: this.discovery,
        }),
        { flag: 'wx', mode: 0o600 },
      );
      renameSync(tmp, this.file);
    } finally {
      if (existsSync(tmp)) unlinkSync(tmp);
    }
  }
  private accept(d: Discovery | null) {
    this.discovery = d;
    const m = d?.manifest,
      p = d?.pointer;
    const candidate =
      m && p
        ? {
            tag: m.tag,
            version: m.version,
            notesMarkdown: m.notesMarkdown,
            channel: m.channel,
            asset: m.assets[0],
            publishedAt: p.publishedAt,
          }
        : d?.legacy
          ? { ...d.legacy, asset: null }
          : null;
    this.status.candidate =
      candidate && compareVersions(candidate.version, buildVersion) > 0 ? candidate : null;
    this.status.phase = this.status.candidate ? 'available' : 'idle';
  }
  preferences(patch: unknown) {
    if (this.transfer || this.flight || this.status.phase === 'installing')
      throw new UpdateFailure('busy');
    const next = updatePreferences.partial().parse(patch);
    if (this.options.mode !== 'windows-nsis' && next.downloadMirror)
      throw new UpdateFailure('integrity');
    if (
      next.includePrerelease !== undefined &&
      next.includePrerelease !== this.status.preferences.includePrerelease
    ) {
      this.accept(null);
      this.status.nextCheck = 0;
    }
    this.status.preferences = { ...this.status.preferences, ...next };
    this.save();
    return this.status;
  }
  private async transport<T>(use: (fetch: UpdateTransport) => Promise<T>) {
    if (this.options.fetch) return use(this.options.fetch);
    const clients: ReturnType<ReturnType<typeof updateTransport>>[] = [];
    try {
      return await use((url, init, mirror) => {
        const client = updateTransport(this.options.dir)(url, mirror);
        clients.push(client);
        return client.fetch(url, init);
      });
    } finally {
      await Promise.allSettled(clients.map((c) => c.close()));
    }
  }
  check(manual: boolean): Promise<UpdateStatus> {
    if (this.flight) return this.flight;
    const s = this.status,
      now = this.now();
    if (
      this.transfer ||
      s.phase === 'installing' ||
      now < this.backoff ||
      (!manual && (!s.preferences.autoCheck || now < s.nextCheck)) ||
      (this.attempted > 0 && now < this.attempted + 60_000)
    )
      return Promise.resolve(s);
    this.attempted = now;
    s.phase = 'checking';
    s.error = null;
    this.flight = this.transport(async (fetch) => {
      try {
        this.accept(
          await discover(this.edition, s.preferences.includePrerelease, fetch, this.cache, now),
        );
        s.lastCheck = now;
        this.backoff = 0;
        s.nextCheck = now + DAY + Math.floor((this.options.random ?? Math.random)() * 3_600_000);
      } catch (e) {
        s.error =
          e instanceof UpdateFailure
            ? e.code
            : e instanceof ZodError || e instanceof SyntaxError
              ? 'integrity'
              : 'network';
        s.phase = 'error';
        this.backoff = e instanceof UpdateFailure && e.retryAt ? e.retryAt : now + 60_000;
        s.nextCheck = this.backoff;
      }
      this.save();
      return s;
    }).finally(() => {
      this.flight = null;
    });
    return this.flight;
  }
  download(tag: string) {
    const s = this.status,
      asset = s.candidate?.asset,
      stage = this.options.stage;
    if (
      this.options.mode !== 'windows-nsis' ||
      !stage ||
      !asset ||
      asset.kind !== 'nsis' ||
      s.candidate?.tag !== tag ||
      this.transfer ||
      this.flight ||
      s.phase === 'installing'
    )
      throw new UpdateFailure('busy');
    const controller = new AbortController();
    this.controller = controller;
    s.phase = 'downloading';
    s.downloaded = 0;
    s.bytesPerSecond = 0;
    s.error = null;
    const temp = join(stage, randomUUID() + '.part');
    this.transfer = this.transport(async (fetch) => {
      let idle: ReturnType<typeof setTimeout> | undefined;
      const arm = () => {
        clearTimeout(idle);
        idle = setTimeout(() => controller.abort(new UpdateFailure('network')), 20_000);
      };
      arm();
      try {
        const official = releaseAsset(tag, asset.name),
          mirror = s.preferences.downloadMirror;
        const r = await fetch(
          mirror ? mirror + '/' + official : official,
          { signal: controller.signal },
          mirror,
        );
        if (!r.ok || !r.body) {
          await r.body?.cancel();
          throw new UpdateFailure('network');
        }
        const length = r.headers.get('content-length');
        if (length !== null && Number(length) !== asset.sizeBytes) {
          await r.body.cancel();
          throw new UpdateFailure('integrity');
        }
        const out = await open(temp, 'wx', 0o600),
          hash = createHash('sha256');
        let last = performance.now(),
          sample = 0;
        try {
          for await (const value of r.body as unknown as AsyncIterable<Uint8Array>) {
            controller.signal.throwIfAborted();
            arm();
            s.downloaded += value.length;
            if (s.downloaded > asset.sizeBytes) throw new UpdateFailure('integrity');
            hash.update(value);
            await out.writeFile(value);
            const time = performance.now(),
              dt = time - last;
            if (dt >= 200) {
              const rate = ((s.downloaded - sample) * 1000) / dt;
              s.bytesPerSecond = s.bytesPerSecond ? 0.7 * s.bytesPerSecond + 0.3 * rate : rate;
              sample = s.downloaded;
              last = time;
            }
          }
          await out.sync();
        } finally {
          await out.close();
        }
        s.phase = 'verifying';
        controller.signal.throwIfAborted();
        if (hash.digest('hex') !== asset.sha256 || s.downloaded !== asset.sizeBytes)
          throw new UpdateFailure('integrity');
        await rename(temp, join(stage, asset.name));
        controller.signal.throwIfAborted();
        s.phase = 'verified';
      } catch (e) {
        s.error =
          controller.signal.aborted && controller.signal.reason === 'cancel'
            ? null
            : e instanceof UpdateFailure
              ? e.code
              : 'network';
        s.phase = s.error ? 'error' : 'available';
      } finally {
        clearTimeout(idle);
        await rm(temp, { force: true });
      }
    }).finally(() => {
      this.transfer = null;
      this.controller = null;
    });
    return s;
  }
  async cancel() {
    this.controller?.abort('cancel');
    await this.transfer;
    return this.status;
  }
  handoff(tag: string) {
    if (
      this.options.mode !== 'windows-nsis' ||
      this.status.phase !== 'verified' ||
      this.status.candidate?.tag !== tag ||
      !this.discovery?.manifest ||
      !this.discovery.pointer
    )
      throw new UpdateFailure('busy');
    return { pointer: this.discovery.pointer, manifest: this.discovery.manifest };
  }
}
