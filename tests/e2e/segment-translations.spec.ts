import { test, expect, type Page, type Route } from '@playwright/test';
import type { TaskRecord } from '@listening/contracts';
import { taskReadRoute, taskSummary } from './task-fixtures';

// FE-03 is frontend-first: sentence translation endpoints are mocked until the backend lands.
function sampleAudio() {
  const rate = 8000,
    samples = rate * 8,
    bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(samples * 2, 40);
  return bytes;
}

const ok = (route: Route, data: unknown) =>
  route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data }) });

async function importMaterial(page: Page) {
  const imported = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: '中文翻译材料',
      format: 'srt',
      text: '1\n00:00:00,000 --> 00:00:04,000\nWe have two dogs.\n\n2\n00:00:04,000 --> 00:00:08,000\nI look forward to it.\n',
      audio: { name: 'translation.wav', mimeType: 'audio/wav', buffer: sampleAudio() },
    },
  });
  expect(imported.ok()).toBeTruthy();
  const { materialId } = (await imported.json()).data;
  const detail = (await (await page.request.get('/api/v1/materials/' + materialId)).json()).data;
  // The overview (where translations live) opens once the material has an exercise.
  const published = await page.request.post(
    '/api/v1/revisions/' + detail.revision.id + '/publish',
    {
      data: { expectedVersion: detail.revision.version },
    },
  );
  expect(published.ok()).toBeTruthy();
  const draft = await page.request.post('/api/v1/exercises', {
    data: {
      materialId,
      materialRevisionId: detail.revision.id,
      title: '翻译练习',
      segmentIds: detail.segments.map((segment: { id: string }) => segment.id),
      blanks: [{ segmentId: detail.segments[0].id, startOffset: 12, endOffset: 16 }],
    },
  });
  expect(draft.ok()).toBeTruthy();
  const exercise = (await draft.json()).data;
  const publish = await page.request.post(
    '/api/v1/exercises/' + exercise.exerciseVersion.id + '/publish',
    { data: { expectedVersion: exercise.exerciseVersion.version } },
  );
  expect(publish.ok()).toBeTruthy();
  return {
    materialId,
    revisionId: detail.revision.id as string,
    segmentIds: detail.segments.map((segment: { id: string }) => segment.id) as string[],
  };
}

test('sentence translations: review, AI-fill missing ones and edit by hand', async ({ page }) => {
  const { materialId, revisionId, segmentIds } = await importMaterial(page);
  const [first, second] = segmentIds;
  const now = '2026-10-13T08:00:00.000Z';
  let generated = false;
  const translationTask: TaskRecord = {
    id: 'job_tr',
    type: 'translate_segments',
    status: 'succeeded',
    stage: '完成',
    input: { materialId, materialRevisionId: revisionId },
    output: { translatedCount: 1, skippedCount: 0, warnings: [] },
    createdAt: now,
    updatedAt: now,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    checkpoints: {},
    history: [],
    events: [],
  };
  let generateBody: Record<string, unknown> | null = null;
  const saves: Array<{ segmentId: string; body: Record<string, unknown> }> = [];
  const base = '**/api/v1/revisions/' + revisionId + '/translations';
  await page.route(base, (route) =>
    ok(route, {
      revisionId,
      language: 'zh-CN',
      model: { configured: true, name: 'mock-text-model' },
      items: [
        {
          segmentId: first,
          text: '我们有两条狗。',
          source: 'subtitle',
          version: 1,
          updatedAt: now,
        },
        ...(generated
          ? [{ segmentId: second, text: '我很期待。', source: 'model', version: 1, updatedAt: now }]
          : []),
      ],
    }),
  );
  await page.route(base + '/generate', async (route) => {
    generateBody = route.request().postDataJSON();
    await ok(route, { id: 'job_tr', type: 'translate_segments', status: 'running', stage: '翻译' });
  });
  await page.route(taskReadRoute('job_tr'), async (route) => {
    generated = true;
    const isSummary = new URL(route.request().url()).searchParams.get('view') === 'summary';
    await ok(route, isSummary ? taskSummary(translationTask) : translationTask);
  });
  await page.route(base + '/*', async (route) => {
    const segmentId = route.request().url().split('/').at(-1)!;
    if (segmentId === 'generate') return route.fallback();
    const body = route.request().postDataJSON();
    saves.push({ segmentId, body });
    await ok(route, { segmentId, text: body.text, source: 'user', version: 2, updatedAt: now });
  });

  await page.goto('/materials/' + materialId);
  const panel = page.locator('details.segment-translations');
  await panel.locator('summary').click();
  await expect(panel.locator('summary')).toContainText('1 / 2 句');
  await expect(panel.getByLabel('第 1 句中文翻译')).toHaveValue('我们有两条狗。');
  await expect(panel.locator('.segment-translations__source.is-subtitle')).toHaveText('字幕');
  await panel.getByLabel('只看缺少译文的句子（1）').check();
  await expect(panel.getByLabel('第 1 句中文翻译')).toHaveCount(0);
  await panel.getByLabel('只看缺少译文的句子（1）').uncheck();

  await panel.getByRole('button', { name: 'AI 补全缺少的译文' }).click();
  await expect.poll(() => generateBody).toEqual({ scope: 'missing' });
  await expect(panel.getByText('已翻译 1 句。')).toBeVisible();
  await expect(panel.getByLabel('第 2 句中文翻译')).toHaveValue('我很期待。');
  await expect(panel.locator('summary')).toContainText('2 / 2 句');
  await expect(panel.getByRole('button', { name: '重新生成 AI 译文（1）' })).toBeVisible();

  // Editing an AI translation saves it as the user's, guarded by its version.
  await panel.getByLabel('第 2 句中文翻译').fill('我很期待这件事。');
  await panel.getByLabel('第 2 句中文翻译').blur();
  await expect(panel.getByText('已保存')).toBeVisible();
  expect(saves).toEqual([
    { segmentId: second, body: { text: '我很期待这件事。', expectedVersion: 1 } },
  ]);
  await expect(panel.locator('.segment-translations__source.is-user')).toHaveText('手动');
});

test('sentence translations explain when the backend has not shipped FE-03 yet', async ({
  page,
}) => {
  const { materialId } = await importMaterial(page);
  // The backend now ships FE-03, so mock the endpoints as not implemented.
  await page.route('**/api/v1/revisions/*/translations**', (route) =>
    route.fulfill({
      status: 501,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'NOT_IMPLEMENTED', message: 'not implemented' } }),
    }),
  );
  await page.goto('/materials/' + materialId);
  const panel = page.locator('details.segment-translations');
  await panel.locator('summary').click();
  await expect(panel.getByText('后端尚未提供句子翻译（FE-03）', { exact: false })).toBeVisible();
  await expect(panel.getByLabel('第 1 句中文翻译')).toBeDisabled();
  await expect(panel.getByRole('button', { name: 'AI 补全缺少的译文' })).toBeDisabled();
});
