import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmod, mkdtemp, mkdir, readdir, rm, writeFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { probe, saveMedia, saveMediaFromPath } from './media.js';

afterEach(() => vi.unstubAllEnvs());
// These two cases use executable POSIX shebang fixtures. The upload cancellation case is portable.
const itPosixFixture = it.skipIf(process.platform === 'win32');

async function waitFor(path: string) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (existsSync(path)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${path}`);
}

describe('media cancellation', () => {
  itPosixFixture('aborts a running ffprobe process when its signal is cancelled', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'listening-probe-'));
    const started = join(dir, 'started');
    const finished = join(dir, 'finished');
    const executable = join(dir, 'fake-ffprobe.cjs');
    try {
      await writeFile(
        executable,
        `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(started)}, 'started');
setTimeout(() => fs.writeFileSync(${JSON.stringify(finished)}, 'finished'), 350);
setInterval(() => {}, 1000);
`,
      );
      await chmod(executable, 0o700);
      vi.stubEnv('LISTENING_FFPROBE', executable);
      const controller = new AbortController();
      const pending = probe('fixture.wav', controller.signal);
      await waitFor(started);
      controller.abort(new Error('probe cancelled'));
      await expect(pending).rejects.toThrow('probe cancelled');
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(existsSync(finished)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('stops an incomplete media upload and removes its temporary file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'listening-media-'));
    await Promise.all([mkdir(join(dir, 'tmp')), mkdir(join(dir, 'media'))]);
    try {
      let started!: () => void;
      const inputStarted = new Promise<void>((resolve) => (started = resolve));
      let sent = false;
      const input = new Readable({
        read() {
          if (sent) return;
          sent = true;
          this.push(Buffer.alloc(1024));
          started();
        },
      });
      const store = {
        list: () => [],
        transaction: (operation: () => unknown) => operation(),
        put: vi.fn(),
      };
      const controller = new AbortController();
      const pending = saveMedia(
        dir,
        store as never,
        input,
        'fixture.wav',
        undefined,
        controller.signal,
      );
      await inputStarted;
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(input.destroyed).toBe(true);
      expect(await readdir(join(dir, 'tmp'))).toEqual([]);
      expect(store.put).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  itPosixFixture(
    'aborts before the record transaction but keeps a completed commit after a later abort',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'listening-media-commit-'));
      await Promise.all([mkdir(join(dir, 'tmp')), mkdir(join(dir, 'media'))]);
      const executable = join(dir, 'fake-ffprobe.cjs');
      await writeFile(
        executable,
        `#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify({format:{duration:'1.25'}}));\n`,
      );
      await chmod(executable, 0o700);
      vi.stubEnv('LISTENING_FFPROBE', executable);
      try {
        const beforePath = join(dir, 'tmp', 'before.wav');
        await writeFile(beforePath, Buffer.from('precommit upload'));
        const beforeStore = {
          list: () => [],
          transaction: (operation: () => unknown) => operation(),
          put: vi.fn(),
        };
        const beforeController = new AbortController();
        await expect(
          saveMediaFromPath(
            dir,
            beforeStore as never,
            beforePath,
            'before.wav',
            () => {
              beforeController.abort(new Error('cancel before commit'));
            },
            beforeController.signal,
          ),
        ).rejects.toThrow('cancel before commit');
        expect(beforeStore.put).not.toHaveBeenCalled();
        await expect(stat(beforePath)).rejects.toMatchObject({ code: 'ENOENT' });

        const committedPath = join(dir, 'tmp', 'committed.wav');
        await writeFile(committedPath, Buffer.from('committed upload'));
        const controller = new AbortController();
        const records = new Map<string, unknown>();
        const store = {
          list: () => [],
          transaction: (operation: () => unknown) => operation(),
          put: vi.fn((_collection: string, id: string, value: unknown) => {
            records.set(id, value);
            controller.abort(new Error('disconnect after commit'));
            return value;
          }),
        };
        const media = await saveMediaFromPath(
          dir,
          store as never,
          committedPath,
          'committed.wav',
          undefined,
          controller.signal,
        );
        expect(controller.signal.aborted).toBe(true);
        expect(records.get(media.id)).toEqual(media);
        expect(await stat(join(dir, 'media', media.filename))).toBeTruthy();
        await expect(stat(committedPath)).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
});
