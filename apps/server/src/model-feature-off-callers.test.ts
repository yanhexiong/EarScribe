import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { readModelSettings, saveModelSettings } from '@listening/runtime';
import { buildServerForTest } from '../../../tests/helpers/server.js';
import { JobRunner } from '../../worker/src/runner.js';
import { defaultAdapters } from '../../worker/src/worker-adapters.js';

it('reports disabled translation and summary reasons without invoking providers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'listening-off-callers-'));
  const { server, runtime } = await buildServerForTest({ dataDir: dir, serveWeb: false });
  try {
    const settings = readModelSettings(dir);
    saveModelSettings(dir, {
      ...settings,
      features: { ...settings.features, translation: 'off', summary: 'off' },
    });
    const material = runtime.app.createMaterial({
      title: 'Off test',
      initialText: 'Cats play outside.',
    });
    const translation = await server.inject({
      method: 'POST',
      url: `/api/v1/revisions/${material.revision!.id}/translations/generate`,
      payload: { scope: 'missing' },
    });
    expect(translation.statusCode).toBe(400);
    expect(translation.json().error.message).toBe('句子翻译未启用');
    const textProvider = vi.fn(() => {
      throw new Error('provider must not be constructed');
    });
    const job = runtime.jobs.enqueue('error_summary', { sessionId: 'no-session-needed' });
    await new JobRunner(runtime, { ...defaultAdapters(dir), text: textProvider }).runOnce();
    expect(runtime.jobs.get(job.id)).toMatchObject({ status: 'failed', error: '学习总结未启用' });
    expect(textProvider).not.toHaveBeenCalled();
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
