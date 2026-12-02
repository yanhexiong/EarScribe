import { expect, test, type Page, type Route } from '@playwright/test';
import { reviewWorkspace } from './review-actions';

function sampleAudio() {
  const rate = 8000;
  const samples = rate * 8;
  const bytes = Buffer.alloc(44 + samples * 2);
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

function json(route: Route, data: unknown) {
  return route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ data }),
  });
}

async function createRevision(page: Page, materialId: string, lines: string[]) {
  const correctedText = lines.join('\n');
  let textStartOffset = 0;
  const segments = lines.map((text, index) => {
    const segment = {
      text,
      textStartOffset,
      textEndOffset: textStartOffset + text.length,
      timeStartMs: index * 4000,
      timeEndMs: (index + 1) * 4000,
      alignmentStatus: 'needs_review',
    };
    textStartOffset += text.length + 1;
    return segment;
  });
  const response = await page.request.post('/api/v1/materials/' + materialId + '/revisions', {
    data: { correctedText, transcriptKind: 'provided', status: 'needs_review', segments },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).data as { id: string; version: number };
}

async function createFixture(page: Page) {
  const imported = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: '待校对材料译文入口',
      format: 'srt',
      text: '1\n00:00:00,000 --> 00:00:04,000\nBut now it is.\n\n2\n00:00:04,000 --> 00:00:08,000\nAnd it works.\n',
      audio: { name: 'translations.wav', mimeType: 'audio/wav', buffer: sampleAudio() },
    },
  });
  expect(imported.ok()).toBeTruthy();
  const { materialId } = (await imported.json()).data as { materialId: string };
  const first = await createRevision(page, materialId, ['But now it is.', 'And it works.']);
  const second = await createRevision(page, materialId, [
    'But now it is.',
    'And it works in this revision.',
  ]);
  const detail = (await (await page.request.get('/api/v1/materials/' + materialId)).json()).data;
  expect(detail.exercises).toHaveLength(0);
  return { materialId, first, second };
}

test('translations are available while reviewing, persist by revision, and wait for saved transcript edits', async ({
  page,
}) => {
  const { materialId, first, second } = await createFixture(page);
  const translations = new Map<string, Array<Record<string, unknown>>>();
  const writes: Array<{ revisionId: string; segmentId: string; text: string }> = [];
  let revisionWrite: { segments: Array<{ text: string; translation?: string }> } | null = null;

  await page.route('**/api/v1/revisions/*/translations', async (route) => {
    const parts = new URL(route.request().url()).pathname.split('/');
    const revisionId = parts.at(-2)!;
    if (route.request().method() !== 'GET') return route.fallback();
    await json(route, {
      revisionId,
      language: 'zh-CN',
      model: { configured: true, name: 'mock-text-provider' },
      items: translations.get(revisionId) ?? [],
    });
  });
  await page.route('**/api/v1/revisions/*/translations/*', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    const parts = new URL(route.request().url()).pathname.split('/');
    const revisionId = parts.at(-3)!;
    const segmentId = parts.at(-1)!;
    const body = route.request().postDataJSON() as { text: string };
    const item = {
      revisionId,
      segmentId,
      text: body.text,
      source: 'user',
      version: 1,
      updatedAt: '2026-10-23T00:00:00.000Z',
    };
    translations.set(revisionId, [...(translations.get(revisionId) ?? []), item]);
    writes.push({ revisionId, segmentId, text: body.text });
    await json(route, item);
  });
  await page.route(`**/api/v1/revisions/${second.id}`, async (route) => {
    if (route.request().method() === 'PATCH')
      revisionWrite = route.request().postDataJSON() as {
        segments: Array<{ text: string; translation?: string }>;
      };
    await route.fallback();
  });

  await page.goto('/materials/' + materialId + '/edit?step=transcript&revision=' + first.id);
  const workspace = reviewWorkspace(page);
  await expect(workspace).toBeVisible();
  const panel = workspace.getByRole('region', { name: '译文任务', exact: true });
  const firstTranslation = workspace.getByLabel('本句中文译文', { exact: true });
  await expect(panel.getByRole('button', { name: '补全缺失译文' })).toBeEnabled();
  await firstTranslation.fill('但现在确实是这样。');
  await firstTranslation.blur();
  await expect(workspace.getByText('已保存', { exact: true })).toBeVisible();
  expect(writes).toEqual([
    { revisionId: first.id, segmentId: expect.any(String), text: '但现在确实是这样。' },
  ]);

  await page.reload();
  const reloadedWorkspace = reviewWorkspace(page);
  await expect(reloadedWorkspace.getByLabel('本句中文译文', { exact: true })).toHaveValue(
    '但现在确实是这样。',
  );

  await page.goto('/materials/' + materialId + '/edit?step=transcript&revision=' + second.id);
  const nextWorkspace = reviewWorkspace(page);
  const translation = nextWorkspace.getByLabel('本句中文译文', { exact: true });
  await expect(translation).toHaveValue('');
  await expect(page.locator('details.segment-translations')).toHaveCount(0);

  await nextWorkspace
    .getByLabel('本句原文', { exact: true })
    .fill('And it works in this version now.');
  await translation.fill('这个版本现在可以正常使用。');
  await nextWorkspace.getByRole('button', { name: '保存原文草稿', exact: true }).click();
  await expect
    .poll(() => revisionWrite?.segments[0]?.translation)
    .toBe('这个版本现在可以正常使用。');
});
