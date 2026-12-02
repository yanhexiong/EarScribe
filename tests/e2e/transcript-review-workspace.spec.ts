import { expect, test } from '@playwright/test';
import type { TaskDetail } from '@listening/contracts';
import { importReadyMaterial } from '../fixtures/ready-material';
import { reviewWorkspace } from './review-actions';
import { mockReviewMedia } from './transcript-review-fixtures';
import { taskReadRoute, taskSummary } from './task-fixtures';
import { routeFeatureReadiness } from './model-settings-fixtures';

const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkaGj4DwAFhAKAjM1mJgAAAABJRU5ErkJggg==',
  'base64',
);

test('review workspace replaces text, edits on double click and uses a processing drawer at narrow widths', async ({
  page,
}) => {
  const pageScripts = new Set<string>();
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith('.js')) pageScripts.add(url.pathname);
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '今日', exact: true })).toBeVisible();
  const homeScripts = new Set(pageScripts);

  await page.setViewportSize({ width: 1440, height: 900 });
  const material = await importReadyMaterial(
    page,
    '阶段二校对工作区',
    'We have two dogs.\n\nThey listen carefully.',
    false,
  );
  await mockReviewMedia(page, material.materialId);
  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&revision=${material.revisionId}`,
  );

  const workspace = reviewWorkspace(page);
  const table = workspace.getByRole('region', { name: '文稿句子表', exact: true });
  await expect(workspace).toBeVisible();
  await expect.poll(() => pageScripts.size).toBeGreaterThan(homeScripts.size);
  await expect(table.locator('[data-row-id]')).toHaveCount(2);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollHeight))
    .toBeLessThanOrEqual(900);
  for (const region of [
    workspace.getByRole('region', { name: '视频预览', exact: true }),
    workspace.getByRole('region', { name: '当前句编辑', exact: true }),
    table,
    workspace.getByRole('region', { name: '文稿底部时间轴', exact: true }),
  ]) {
    await expect(region).toBeInViewport({ ratio: 1 });
  }

  await workspace.focus();
  await page.keyboard.press('Control+f');
  const replace = table.getByRole('region', { name: '搜索替换', exact: true });
  await expect(replace.getByLabel('替换查找内容')).toBeFocused();
  await replace.getByLabel('替换查找内容').fill('dogs');
  await replace.getByLabel('替换为').fill('cats');
  await expect(replace.getByRole('status')).toContainText('影响 1 句，共 1 处');
  await replace.locator('details.review-replace__preview > summary').click();
  await expect(replace.getByText('We have two cats.')).toBeVisible();
  await replace.getByRole('button', { name: '替换全部', exact: true }).click();
  await expect(workspace.getByLabel('本句原文', { exact: true })).toHaveValue('We have two cats.');
  await workspace.focus();
  await page.keyboard.press('Control+z');
  await expect(workspace.getByLabel('本句原文', { exact: true })).toHaveValue('We have two dogs.');

  const second = table.locator('[data-row-id]').nth(1);
  await second.dblclick();
  await expect(workspace.getByLabel('本句原文', { exact: true })).toBeFocused();

  await workspace.getByRole('button', { name: '处理设置', exact: true }).click();
  const processing = page.getByRole('dialog', { name: '处理设置', exact: true });
  await expect(processing).toBeVisible();
  await processing.getByRole('button', { name: '关闭处理设置' }).click();
  await expect(processing).toBeHidden();

  await page.setViewportSize({ width: 1024, height: 1200 });
  const video = await workspace.getByRole('region', { name: '视频预览' }).boundingBox();
  const editor = await workspace.getByRole('region', { name: '当前句编辑' }).boundingBox();
  const sentenceTable = await table.boundingBox();
  expect(video && editor && sentenceTable).toBeTruthy();
  expect(editor!.y).toBeGreaterThanOrEqual(video!.y + video!.height - 1);
  expect(sentenceTable!.y).toBeGreaterThanOrEqual(editor!.y + editor!.height - 1);

  await page.setViewportSize({ width: 390, height: 900 });
  await expect(workspace).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('a 1000 sentence review list keeps virtual rows bounded and reaches the last long sentence', async ({
  page,
}) => {
  const lines = Array.from(
    { length: 1000 },
    (_, index) => `Sentence ${index + 1} contains enough words to review its complete text.`,
  );
  const finalSentence =
    'Sentence 1000: ' + 'a long wrapped line for subtitle and translation review. '.repeat(8);
  lines[999] = finalSentence;
  const imported = await importReadyMaterial(
    page,
    '一千句校对虚拟表',
    'Placeholder sentence.',
    false,
  );
  const { materialId, revisionId } = imported;
  const response = await page.request.get(`/api/v1/materials/${materialId}`);
  const detail = (await response.json()).data;
  let textStartOffset = 0;
  const segments = lines.map((text, index) => {
    const segment = {
      id: `virtual_${index + 1}`,
      revisionId,
      ordinal: index,
      text,
      textStartOffset,
      textEndOffset: textStartOffset + text.length,
      timeStartMs: null,
      timeEndMs: null,
      alignmentStatus: 'needs_review',
      excludedFromExercises: false,
      createdAt: '2026-10-31T00:00:00.000Z',
    };
    textStartOffset += text.length + 1;
    return segment;
  });
  const virtualDetail = {
    ...detail,
    material: { ...detail.material, mediaId: null, durationMs: null },
    revision: { ...detail.revision, correctedText: lines.join('\n') },
    segments,
  };
  await page.route(
    (url) => url.pathname === `/api/v1/materials/${materialId}`,
    (route) => route.fulfill({ json: { data: virtualDetail } }),
  );
  await page.route(`**/api/v1/materials/${materialId}/video-source`, (route) =>
    route.fulfill({
      json: {
        data: {
          materialId,
          status: 'unsupported',
          reason: '此测试没有视频画面。',
          width: null,
          height: null,
          durationMs: null,
          sourceUrl: null,
          fetchJobId: null,
        },
      },
    }),
  );
  await page.goto(`/materials/${materialId}/edit?step=transcript&revision=${revisionId}`);

  const workspace = reviewWorkspace(page);
  const viewport = workspace.getByTestId('review-sentence-viewport');
  const rows = viewport.locator('[data-row-id]');
  const lastRow = viewport.locator('[data-row-id="virtual_1000"]');
  const scrollToLastRow = () =>
    expect
      .poll(async () => {
        await viewport.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        return lastRow.isVisible();
      })
      .toBe(true);
  await expect(workspace).toBeVisible();
  await expect(viewport.locator('[data-row-id="virtual_1"]')).toBeInViewport();
  expect(await rows.count()).toBeLessThan(30);
  await scrollToLastRow();
  await expect(lastRow.locator('.review-sentence-row__text > [lang="en"]')).toHaveText(
    finalSentence.trim(),
  );
  await expect(lastRow).toBeInViewport();
  await expect.poll(() => rows.count()).toBeLessThan(30);
  const pixelsToBottom = () =>
    viewport.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);
  await expect.poll(pixelsToBottom).toBeLessThanOrEqual(2);
  await viewport.evaluate((element) => {
    element.scrollTop -= element.clientHeight;
  });
  await expect.poll(pixelsToBottom).toBeGreaterThan(100);
  await scrollToLastRow();
  await expect(lastRow).toBeInViewport();
  await workspace.getByRole('button', { name: /^已确认\s/ }).click();
  await expect(rows).toHaveCount(0);
  await workspace.getByRole('button', { name: /^全部\s/ }).click();
  await expect(viewport.locator('[data-row-id="virtual_1"]')).toBeInViewport();
});

test('virtual row measurement follows shortened and expanded text and remeasures at a narrower width', async ({
  page,
}) => {
  const material = await importReadyMaterial(page, '文稿行高测量', 'A sentence to edit.', false);
  await mockReviewMedia(page, material.materialId);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&revision=${material.revisionId}`,
  );

  const workspace = reviewWorkspace(page);
  const row = workspace
    .getByRole('region', { name: '文稿句子表', exact: true })
    .locator('[data-row-id]')
    .first();
  const text = workspace.getByLabel('本句原文', { exact: true });
  await expect(row).toBeVisible();
  await text.fill('An initially long source clause without a stop '.repeat(12));
  await expect.poll(async () => (await row.boundingBox())!.height).toBeGreaterThan(100);
  const originalHeight = (await row.boundingBox())!.height;

  await text.fill('One short line.');
  await expect.poll(async () => (await row.boundingBox())!.height).toBeLessThan(originalHeight);
  const shortHeight = (await row.boundingBox())!.height;

  await text.fill('A long editable sentence. '.repeat(45));
  await expect
    .poll(async () => (await row.boundingBox())!.height)
    .toBeGreaterThan(shortHeight + 40);
  const wideHeight = (await row.boundingBox())!.height;

  await page.setViewportSize({ width: 1100, height: 900 });
  await expect.poll(async () => (await row.boundingBox())!.height).toBeGreaterThan(wideHeight);
  const viewport = workspace.getByTestId('review-sentence-viewport');
  // At the narrowest wide layout the list shares the upper band with the video.
  await expect.poll(async () => (await viewport.boundingBox())!.height).toBeGreaterThanOrEqual(120);
  await expect(row).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1100);
});

test('version switching protects dirty text and compares only saved revisions', async ({
  page,
}) => {
  const material = await importReadyMaterial(
    page,
    '文稿版本菜单',
    'Current saved sentence.\n\nA second saved sentence.',
    false,
  );
  const original = (
    await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json()
  ).data;
  const revisedLines = ['Current saved sentence.', 'A newer second sentence.'];
  let textStartOffset = 0;
  const revised = await page.request.post(`/api/v1/materials/${material.materialId}/revisions`, {
    data: {
      correctedText: revisedLines.join('\n'),
      transcriptKind: 'edited',
      status: 'needs_review',
      segments: revisedLines.map((text, index) => {
        const segment = original.segments[index] as Record<string, unknown>;
        const input = {
          text,
          textStartOffset,
          textEndOffset: textStartOffset + text.length,
          timeStartMs: segment.timeStartMs,
          timeEndMs: segment.timeEndMs,
          alignmentStatus: 'manual',
        };
        textStartOffset += text.length + 1;
        return input;
      }),
    },
  });
  expect(revised.ok()).toBeTruthy();
  const newerRevisionId = (await revised.json()).data.id as string;
  let catalogRequests = 0;
  await page.route(`**/api/v1/materials/${material.materialId}/revisions`, async (route) => {
    if (route.request().method() === 'GET') catalogRequests += 1;
    await route.fallback();
  });
  await page.route(`**/api/v1/revisions/${newerRevisionId}`, async (route) => {
    if (route.request().method() === 'PATCH') {
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'CONFLICT', message: '版本已更新。' } }),
      });
      return;
    }
    await route.fallback();
  });
  // Autosave is refused too, so the edit stays unsaved and the switch has to ask.
  await page.route(`**/api/v1/revisions/${newerRevisionId}/autosave`, (route) =>
    route.fulfill({
      status: 409,
      json: {
        error: { code: 'CONFLICT', message: '版本已更新。', details: { currentVersion: 9 } },
      },
    }),
  );
  await mockReviewMedia(page, material.materialId);
  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&revision=${newerRevisionId}`,
  );

  const workspace = reviewWorkspace(page);
  const menu = workspace.locator('details.review-version-menu');
  const versionButton = menu.locator(':scope > summary');
  await expect(workspace.getByLabel('本句原文', { exact: true })).toHaveValue(
    'Current saved sentence.',
  );
  expect(catalogRequests).toBe(0);
  await workspace.getByLabel('本句原文', { exact: true }).fill('Unsaved wording.');
  await versionButton.click();
  await expect.poll(() => catalogRequests).toBe(1);
  const firstVersion = menu.locator('.review-version-menu__row').filter({ hasText: 'v1' });
  await firstVersion.getByRole('button', { name: '切换', exact: true }).click();
  const decision = page.getByRole('dialog', { name: '切换文稿版本', exact: true });
  await expect(decision).toBeVisible();
  await decision.getByRole('button', { name: '保存并切换', exact: true }).click();
  await expect(decision.getByRole('alert')).toHaveText('保存失败，仍停留在当前版本。');
  await expect(page).toHaveURL(new RegExp(`revision=${newerRevisionId}`));
  await decision.getByRole('button', { name: '继续编辑' }).click();

  await versionButton.click();
  await expect.poll(() => catalogRequests).toBe(2);
  const retryFirstVersion = menu.locator('.review-version-menu__row').filter({ hasText: 'v1' });
  await retryFirstVersion.getByRole('button', { name: '切换', exact: true }).click();
  await expect(decision).toBeVisible();
  await decision.getByRole('button', { name: '放弃修改并切换' }).click();
  await expect(page).toHaveURL(new RegExp(`revision=${material.revisionId}`));
  await expect(workspace.getByLabel('本句原文', { exact: true })).toHaveValue(
    'Current saved sentence.',
  );

  await versionButton.click();
  await expect.poll(() => catalogRequests).toBe(3);
  const newerVersion = menu.locator('.review-version-menu__row').filter({ hasText: 'v2' });
  await newerVersion.getByRole('button', { name: '对比', exact: true }).click();
  const comparison = page.getByRole('dialog', { name: '已保存版本对比', exact: true });
  await expect(comparison).toBeVisible();
  await expect(comparison).toContainText('未保存修改不参与对比');
  await expect(comparison.locator('ins')).toContainText('newer');
  await expect(comparison.locator('del')).toContainText('saved');
});

test('subtitle frame seeking drives split, save, reload and a second split', async ({ page }) => {
  const material = await importReadyMaterial(
    page,
    '字幕时间轴拆句',
    'We have two dogs because they are friendly.',
    false,
  );
  const importedDetail = (
    await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json()
  ).data;
  const text = importedDetail.segments[0].text as string;
  const created = await page.request.post(`/api/v1/materials/${material.materialId}/revisions`, {
    data: {
      correctedText: text,
      transcriptKind: 'provided',
      status: 'needs_review',
      segments: [
        {
          text,
          textStartOffset: 0,
          textEndOffset: text.length,
          timeStartMs: 0,
          timeEndMs: 8000,
          alignmentStatus: 'manual',
          alignmentReview: {
            engine: 'subtitle_ocr',
            confidence: 0.94,
            needsListeningReview: false,
            reasons: [],
          },
        },
      ],
    },
  });
  expect(created.ok()).toBeTruthy();
  const revisionId = (await created.json()).data.id as string;
  await page.route('**/api/v1/media/*/waveform', (route) =>
    route.fulfill({
      json: {
        data: {
          version: 1,
          peaksPerSecond: 2,
          durationMs: 8000,
          peaks: Array.from({ length: 16 }, (_, index) => (index % 2 ? 150 : 80)),
        },
      },
    }),
  );
  await page.route(`**/api/v1/materials/${material.materialId}/video-source`, (route) =>
    route.fulfill({
      json: {
        data: {
          materialId: material.materialId,
          status: 'ready',
          reason: null,
          width: 1280,
          height: 720,
          durationMs: 7800,
          sourceUrl: null,
          fetchJobId: null,
        },
      },
    }),
  );
  const sampledTimes: number[] = [];
  await page.route(`**/api/v1/materials/${material.materialId}/video-source/frame**`, (route) => {
    sampledTimes.push(Number(new URL(route.request().url()).searchParams.get('atMs')));
    return route.fulfill({ contentType: 'image/png', body: pixel });
  });
  await page.route(`**/api/v1/materials/${material.materialId}/video-source/playback`, (route) =>
    route.fulfill({ status: 416, body: '' }),
  );
  await page.goto(`/materials/${material.materialId}/edit?step=transcript&revision=${revisionId}`);

  const workspace = reviewWorkspace(page);
  const picturesToggle = workspace.getByRole('button', { name: '取样画面 · 6 张' });
  await expect(picturesToggle).toHaveAttribute('aria-expanded', 'false');
  const pictures = workspace.getByRole('group', { name: '时间轴取样画面' });
  await expect(pictures).toHaveCount(0);
  await picturesToggle.click();
  await expect(workspace.getByRole('button', { name: '收起取样画面' })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expect(pictures.getByRole('button')).toHaveCount(6);
  expect(sampledTimes.every((time) => time < 7800)).toBe(true);
  await pictures.getByRole('button').nth(1).click();
  await expect(page.locator('.review-video-preview__time')).toContainText('0:01.56');
  await workspace.focus();
  await page.keyboard.press('s');
  const rows = workspace
    .getByRole('region', { name: '文稿句子表', exact: true })
    .locator('[data-row-id]');
  await expect(rows).toHaveCount(2);
  await workspace.getByRole('button', { name: '保存原文草稿', exact: true }).click();
  await expect(rows).toHaveCount(2);
  await page.reload();
  const reloaded = reviewWorkspace(page);
  const reloadedRows = reloaded
    .getByRole('region', { name: '文稿句子表', exact: true })
    .locator('[data-row-id]');
  await expect(reloadedRows).toHaveCount(2);

  await reloaded.getByRole('option', { name: '选择第 2 句', exact: true }).click();
  await reloaded.getByRole('slider', { name: '播放头', exact: true }).press('Shift+ArrowRight');
  await expect(page.locator('.review-video-preview__time')).toContainText('0:02.56');
  await reloaded.focus();
  await page.keyboard.press('s');
  await expect(reloadedRows).toHaveCount(3);
  await reloaded.getByRole('button', { name: '保存原文草稿', exact: true }).click();
  await page.reload();
  await expect(
    reviewWorkspace(page)
      .getByRole('region', { name: '文稿句子表', exact: true })
      .locator('[data-row-id]'),
  ).toHaveCount(3);
});

test('translation tasks cancel and a 409 keeps the manual draft available to save again', async ({
  page,
}) => {
  const material = await importReadyMaterial(
    page,
    '工作区译文任务',
    'We have two dogs.\n\nI like the red car.',
    false,
  );
  const detail = (await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json())
    .data;
  const revisionId = detail.revision.id as string;
  const [first, second] = detail.segments.map((segment: { id: string }) => segment.id) as string[];
  const now = '2026-10-31T00:00:00.000Z';
  const taskId = 'workspace-translation-task';
  let task: TaskDetail = {
    id: taskId,
    type: 'translate_segments',
    status: 'running',
    stage: '翻译缺失译文',
    input: { materialId: material.materialId, materialRevisionId: revisionId },
    createdAt: now,
    updatedAt: now,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    checkpoints: {},
    history: [],
    events: [],
  };
  const savedTranslations = [
    {
      segmentId: first,
      text: '我们有两条狗。',
      source: 'subtitle',
      version: 1,
      updatedAt: now,
    },
  ];
  let saveCount = 0;

  await routeFeatureReadiness(page, { cloze: true });
  await page.route(`**/api/v1/revisions/${revisionId}/translations`, (route) =>
    route.fulfill({
      json: {
        data: {
          revisionId,
          language: 'zh-CN',
          model: { configured: true, name: 'fixture-text' },
          items:
            saveCount > 0
              ? [
                  ...savedTranslations,
                  {
                    segmentId: second,
                    text: '服务端当前译文。',
                    source: 'user',
                    version: 2,
                    updatedAt: now,
                  },
                ]
              : savedTranslations,
        },
      },
    }),
  );
  await page.route(`**/api/v1/revisions/${revisionId}/translations/generate`, (route) =>
    route.fulfill({
      json: {
        data: { id: taskId, type: 'translate_segments', status: 'running', stage: '翻译缺失译文' },
      },
    }),
  );
  await page.route(taskReadRoute(taskId), (route) =>
    route.fulfill({
      json: {
        data: new URL(route.request().url()).searchParams.has('view') ? taskSummary(task) : task,
      },
    }),
  );
  await page.route(`**/api/v1/jobs/${taskId}/stop`, async (route) => {
    task = { ...task, status: 'cancelled', stage: '任务已取消' };
    await route.fulfill({ json: { data: task } });
  });
  await page.route(`**/api/v1/revisions/${revisionId}/translations/${second}`, async (route) => {
    saveCount += 1;
    if (saveCount === 1) {
      return route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'CONFLICT', message: '译文已被更新。' } }),
      });
    }
    const body = route.request().postDataJSON() as { text: string };
    return route.fulfill({
      json: {
        data: {
          revisionId,
          segmentId: second,
          text: body.text,
          source: 'user',
          version: 3,
          updatedAt: now,
        },
      },
    });
  });
  await page.route('**/api/v1/jobs', (route) => route.fulfill({ json: { data: [] } }));
  await mockReviewMedia(page, material.materialId);
  await page.goto(`/materials/${material.materialId}/edit?step=transcript&revision=${revisionId}`);

  const workspace = reviewWorkspace(page);
  const taskPanel = workspace.getByRole('region', { name: '译文任务', exact: true });
  await expect(taskPanel.getByRole('button', { name: '补全缺失译文' })).toBeEnabled();
  await taskPanel.getByRole('button', { name: '补全缺失译文' }).click();
  await expect(taskPanel.getByRole('button', { name: '取消', exact: true })).toBeVisible();
  await taskPanel.getByRole('button', { name: '取消', exact: true }).click();
  await expect(workspace.getByText('翻译任务已取消，已生成的译文仍保留。')).toBeVisible();

  const sentenceRows = workspace.getByRole('region', { name: '文稿句子表', exact: true });
  await sentenceRows.locator('[data-row-id]').nth(1).click();
  const translation = workspace.getByLabel('本句中文译文', { exact: true });
  await translation.fill('我喜欢红色的汽车。');
  await translation.blur();
  await expect(workspace).toContainText('译文版本已更新');
  await expect(translation).toHaveValue('我喜欢红色的汽车。');
  await translation.focus();
  await translation.press('Control+a');
  await translation.fill('我喜欢那辆红车。');
  await translation.blur();
  await expect(workspace.getByText('已保存', { exact: true })).toBeVisible();
  expect(saveCount).toBe(2);
});
