import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildServerForTest } from '../../../tests/helpers/server.js';

it('validates and persists shortcut overrides and restores them with a backup', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'listening-shortcuts-test-'));
  const path = '/api/v1/settings/shortcuts';
  const overrides = {
    'dictation.playToggle': 'Alt+KeyO',
    'transcript.prev': null,
    'transcript.next': 'ArrowUp',
  };
  let built = await buildServerForTest({ dataDir: dir });
  try {
    const read = () => built.server.inject(path);
    const replace = (payload: object) => built.server.inject({ method: 'PUT', url: path, payload });
    expect((await read()).json().data).toEqual({});
    expect((await replace(overrides)).json().data).toEqual(overrides);

    const conflicts = await replace({ 'transcript.next': 'ArrowUp' });
    expect(conflicts.statusCode).toBe(400);
    expect((await read()).json().data).toEqual(overrides);

    await built.server.close();
    built = await buildServerForTest({ dataDir: dir });
    expect((await read()).json().data).toEqual(overrides);

    const backup = await built.runtime.backups.create();
    const bytes = await readFile(join(dir, 'backups', backup.filename));
    const validated = await built.runtime.backups.validate(bytes);
    expect((await replace({})).json().data).toEqual({});
    await built.runtime.backups.apply(validated.id);
    expect((await read()).json().data).toEqual(overrides);
  } finally {
    await built.server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
