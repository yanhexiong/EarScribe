import { mkdtemp, readFile, writeFile, stat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { buildServerForTest } from '../../../tests/helpers/server.js';

it('only converts v1 on a new settings save and never exposes its key in preferences', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'listening-v1-http-'));
  const built = await buildServerForTest({ dataDir: dir, serveWeb: false });
  try {
    const key = 'fake-v1-http-secret-39';
    const original = Buffer.from(
      JSON.stringify({
        text: { baseURL: 'https://fixture.invalid/v1', model: 'old-text', apiKey: key },
      }) + '\n',
    );
    const path = join(dir, 'secrets.json');
    await writeFile(path, original, { mode: 0o600 });
    const before = await stat(path);
    const models = await built.server.inject('/api/v1/settings/models');
    expect(models.statusCode).toBe(200);
    expect(models.json().data.resolvedFeatures.translation.available).toBe(true);
    const settings = await built.server.inject('/api/v1/settings');
    expect(Object.keys(settings.json().data).sort()).toEqual(['preferences', 'runtime']);
    expect(models.body + settings.body).not.toContain(key);
    expect(await readFile(path)).toEqual(original);
    expect((await stat(path)).mtimeMs).toBe(before.mtimeMs);
    await expect(stat(join(dir, 'secrets.v1.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    const saved = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/providers',
      payload: {
        name: 'New model',
        protocol: 'openai-chat',
        baseURL: 'https://fixture.invalid/v1',
        apiKey: 'fake-new-key-39',
        models: [],
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).not.toContain(key);
    expect(await readFile(join(dir, 'secrets.v1.json'))).toEqual(original);
    if (process.platform !== 'win32')
      expect((await stat(join(dir, 'secrets.v1.json'))).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(path, 'utf8')).version).toBe(2);
  } finally {
    await built.server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
