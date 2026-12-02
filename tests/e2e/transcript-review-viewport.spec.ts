import { expect, test } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import ffmpeg from '@ffmpeg-installer/ffmpeg';
import type { TaskSummary } from '@listening/contracts';
import { importReadyMaterial } from '../fixtures/ready-material';
import { reviewWorkspace } from './review-actions';
import { mockReviewMedia } from './transcript-review-fixtures';

function sampleVideo() {
  const result = spawnSync(ffmpeg.path, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=black:s=320x180:r=10:d=8',
    '-an',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    'frag_keyframe+empty_moov+default_base_moof',
    '-f',
    'mp4',
    'pipe:1',
  ]);
  expect(result.status, result.stderr.toString()).toBe(0);
  return result.stdout;
}

test('long bilingual review keeps the source, translation and timing fields usable in one viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const title =
    'LTT Official Bilingual · Long HomeView Review Session with Multiple Product Updates';
  const imported = await importReadyMaterial(page, title, 'Fixture source.', false);
  const { materialId, revisionId } = imported;
  const original = (await (await page.request.get(`/api/v1/materials/${materialId}`)).json()).data;
  const english = Array.from(
    { length: 113 },
    (_, index) =>
      `Sentence ${String(index + 1).padStart(3, '0')} describes a separate LTT product update.`,
  );
  let textStartOffset = 0;
  const segments = english.map((text, index) => {
    const segment = {
      ...original.segments[0],
      id: `round25_bilingual_${index + 1}`,
      revisionId,
      ordinal: index,
      text,
      textStartOffset,
      textEndOffset: textStartOffset + text.length,
      timeStartMs: Math.floor((index * 545_000) / english.length),
      timeEndMs: Math.floor(((index + 1) * 545_000) / english.length),
      alignmentStatus: 'needs_review',
      excludedFromExercises: false,
    };
    textStartOffset += text.length + 2;
    return segment;
  });
  let detail = {
    ...original,
    material: { ...original.material, title, durationMs: 545_000 },
    revision: { ...original.revision, correctedText: english.join('\n\n'), status: 'needs_review' },
    segments,
  };
  await page.route(
    (url) => url.pathname === `/api/v1/materials/${materialId}`,
    (route) => route.fulfill({ json: { data: detail } }),
  );
  await page.route(`**/api/v1/revisions/${revisionId}/translations`, (route) =>
    route.fulfill({
      json: {
        data: {
          revisionId,
          language: 'zh-CN',
          model: { configured: false, name: null },
          items: segments.map((segment, index) => ({
            segmentId: segment.id,
            text: `第 ${index + 1} 句：记录对应的中文对照译文。`,
            source: 'subtitle',
            version: 1,
            updatedAt: '2026-10-31T00:00:00.000Z',
          })),
        },
      },
    }),
  );
  await page.route(`**/api/v1/revisions/${revisionId}`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    const update = route.request().postDataJSON();
    const nextSegments = update.segments.map(
      (segment: (typeof detail.segments)[number], index: number) => ({
        ...detail.segments[index],
        ...segment,
        id: detail.segments[index]!.id,
        revisionId,
        ordinal: index,
        createdAt: detail.segments[index]!.createdAt ?? '2026-10-31T00:00:00.000Z',
      }),
    );
    detail = {
      ...detail,
      revision: {
        ...detail.revision,
        correctedText: update.correctedText,
        version: detail.revision.version + 1,
        status: 'needs_review',
      },
      segments: nextSegments,
    };
    await route.fulfill({
      json: {
        data: {
          id: revisionId,
          version: detail.revision.version,
          status: detail.revision.status,
        },
      },
    });
  });
  await mockReviewMedia(page, materialId, 545_000);
  await page.route(`**/api/v1/materials/${materialId}/video-source`, (route) =>
    route.fulfill({
      json: {
        data: {
          materialId,
          status: 'ready',
          reason: null,
          width: 1280,
          height: 720,
          durationMs: 545_000,
          sourceUrl: null,
          fetchJobId: null,
        },
      },
    }),
  );
  await page.route(`**/api/v1/materials/${materialId}/video-source/playback`, (route) =>
    route.fulfill({ status: 416, body: '' }),
  );
  await page.goto(`/materials/${materialId}/edit?step=transcript&revision=${revisionId}`);

  const workspace = reviewWorkspace(page);
  const editor = workspace.getByRole('region', { name: '当前句编辑', exact: true });
  await expect(workspace.locator('.transcript-review-workspace__counts')).toContainText('0 / 113');
  await expect(editor.getByLabel('本句原文', { exact: true })).toHaveValue(english[0]!);
  await expect(editor.getByLabel('本句中文译文', { exact: true })).toHaveValue(
    '第 1 句：记录对应的中文对照译文。',
  );

  const editorBox = await editor.boundingBox();
  expect(editorBox).toBeTruthy();
  expect(editorBox!.height).toBeGreaterThanOrEqual(120);
  const primaryFields = [
    editor.getByLabel('本句原文', { exact: true }),
    editor.getByLabel('本句中文译文', { exact: true }),
    editor.getByLabel('本句开始时间', { exact: true }),
    editor.getByLabel('本句结束时间', { exact: true }),
  ];
  for (const field of primaryFields) {
    const box = await field.boundingBox();
    expect(box).toBeTruthy();
    expect(box!.y).toBeGreaterThanOrEqual(editorBox!.y - 1);
    expect(box!.y + box!.height).toBeLessThanOrEqual(editorBox!.y + editorBox!.height + 1);
    await expect(field).toBeInViewport();
  }
  const editHeight = await editor.evaluate((element) => element.clientHeight);
  expect(await editor.evaluate((element) => element.scrollHeight)).toBeLessThanOrEqual(
    editHeight + 1,
  );
  const mainActions = [
    editor.getByRole('button', { name: '确认并下一句', exact: true }),
    editor.getByRole('button', { name: '拆分', exact: true }),
    editor.getByRole('button', { name: '合并下一句', exact: true }),
  ];
  for (const button of mainActions) {
    const box = await button.boundingBox();
    expect(box).toBeTruthy();
    expect(box!.y).toBeGreaterThanOrEqual(editorBox!.y - 1);
    expect(box!.y + box!.height).toBeLessThanOrEqual(editorBox!.y + editorBox!.height + 1);
    await expect(button).toBeVisible();
    await expect(button).toBeInViewport();
  }
  const translationTools = workspace.locator('.review-translation-tools');
  await expect(translationTools).toBeVisible();
  await expect(workspace.locator('.transcript-review-workspace__toolbar')).toContainText(
    '句子译文',
  );
  expect(
    await translationTools.evaluate((element) =>
      element.parentElement?.classList.contains('transcript-review-workspace__status-group'),
    ),
  ).toBe(true);
  const reference = editor.locator('.review-current-editor__reference');
  await expect(reference.locator('summary')).toHaveText('本句参考画面 · 按时间取样');
  await expect(reference).not.toHaveAttribute('open', '');
  const frame = await workspace.locator('.review-video-preview__frame').boundingBox();
  expect(frame).toBeTruthy();
  expect(frame!.width / frame!.height).toBeCloseTo(16 / 9, 1);
  // The picture takes the height the editor and timeline leave, not a fixed sidebar width.
  expect(frame!.width).toBeGreaterThanOrEqual(520);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollHeight))
    .toBeLessThanOrEqual(900);

  for (const height of [900, 850, 800, 760]) {
    await page.setViewportSize({ width: 1440, height });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollHeight))
      .toBeLessThanOrEqual(height);
    const preview = workspace.locator('.review-video-preview');
    const panel = await preview.boundingBox();
    expect(panel).toBeTruthy();
    for (const child of ['.review-video-preview__frame', '.review-video-preview__controls']) {
      const bounds = await preview.locator(child).boundingBox();
      expect(bounds).toBeTruthy();
      expect(bounds!.y).toBeGreaterThanOrEqual(panel!.y - 1);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(panel!.y + panel!.height + 1);
      expect(bounds!.x).toBeGreaterThanOrEqual(panel!.x - 1);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(panel!.x + panel!.width + 1);
    }
    const resizedFrame = await preview.locator('.review-video-preview__frame').boundingBox();
    expect(resizedFrame!.width / resizedFrame!.height).toBeCloseTo(16 / 9, 1);
    expect((await editor.boundingBox())!.height).toBeGreaterThanOrEqual(120);
  }
  // A laptop window with browser bars stays pinned; only very short windows scroll.
  await page.setViewportSize({ width: 1440, height: 750 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollHeight))
    .toBeLessThanOrEqual(750);
  await page.setViewportSize({ width: 1440, height: 560 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollHeight))
    .toBeGreaterThan(560);

  await page.setViewportSize({ width: 1440, height: 900 });
  await reference.locator('summary').click();
  await expect(reference.getByRole('img', { name: /参考画面/ })).toBeVisible();
  // Opening the reference grows the editor band and shrinks the video; the page never scrolls.
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollHeight))
    .toBeLessThanOrEqual(900);
  for (const button of mainActions) {
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeInViewport();
    const bounds = await button.boundingBox();
    expect(bounds).toBeTruthy();
    const expandedEditor = await editor.boundingBox();
    expect(bounds!.y).toBeGreaterThanOrEqual(expandedEditor!.y - 1);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(
      expandedEditor!.y + expandedEditor!.height + 1,
    );
  }
  await reference.locator('summary').click();
  await expect(reference.locator('img')).toBeHidden();
  await editor.evaluate((element) => (element.scrollTop = 0));
  await mainActions[1]!.click();
  const workspaceNotice = workspace.locator(':scope > .notice[role="status"]');
  await expect(workspaceNotice).toContainText('请先把播放头移到本句范围内');
  await mainActions[2]!.click();
  await expect(workspaceNotice).toContainText('已合并下一句');
  await mainActions[0]!.click();
  await expect(page.getByText('本句已确认并保存，继续处理下一句。', { exact: true })).toBeVisible();
  await expect(page.locator('.page-stack > .save-status')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollHeight))
    .toBeLessThanOrEqual(900);

  const queuedSpeech: TaskSummary = {
    id: 'viewport-local-speech',
    type: 'local_transcribe',
    status: 'queued',
    stage: '排队中',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    attempts: 0,
    runAttempt: 0,
    inputVersion: 1,
    historyCount: 0,
    inputSummary: { materialId },
    checkpointSummary: {},
  };
  await page.route('**/api/v1/jobs', (route) => route.fulfill({ json: { data: [queuedSpeech] } }));
  await page.route('**/api/v1/jobs/viewport-local-speech?view=summary', (route) =>
    route.fulfill({ json: { data: queuedSpeech } }),
  );
  await page.reload();
  await expect(page.locator('.transcript-task-banner')).toContainText('排队中');
  await mainActions[2]!.click();
  await expect(workspaceNotice).toContainText('已合并下一句');
  await mainActions[0]!.click();
  await expect(page.getByText('本句已确认并保存，继续处理下一句。', { exact: true })).toBeVisible();
  const crowdedEditor = await editor.boundingBox();
  expect(crowdedEditor).toBeTruthy();
  for (const control of [...primaryFields, ...mainActions]) {
    const bounds = await control.boundingBox();
    expect(bounds).toBeTruthy();
    expect(bounds!.y).toBeGreaterThanOrEqual(crowdedEditor!.y);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(
      crowdedEditor!.y + crowdedEditor!.height,
    );
  }
  expect(await editor.evaluate((element) => element.scrollHeight)).toBeLessThanOrEqual(
    await editor.evaluate((element) => element.clientHeight),
  );
});

test('review splitters persist and the draggable video window follows the timeline', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const material = await importReadyMaterial(
    page,
    '分栏与大视频预览',
    'One two three four.\n\nAnother simple sentence.',
    false,
  );
  const video = sampleVideo();
  await page.route(`**/api/v1/materials/${material.materialId}/video-source`, (route) =>
    route.fulfill({
      json: {
        data: {
          materialId: material.materialId,
          status: 'ready',
          reason: null,
          width: 1280,
          height: 720,
          durationMs: 8000,
          sourceUrl: null,
          fetchJobId: null,
        },
      },
    }),
  );
  await page.route(`**/api/v1/materials/${material.materialId}/video-source/playback`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'video/mp4',
      headers: { 'Accept-Ranges': 'bytes' },
      body: video,
    }),
  );
  await page.route('**/api/v1/media/*/waveform', (route) =>
    route.fulfill({
      json: {
        data: {
          version: 1,
          peaksPerSecond: 2,
          durationMs: 8000,
          peaks: Array(16).fill(128),
        },
      },
    }),
  );
  await page.goto(`/materials/${material.materialId}/edit?revision=${material.revisionId}`);
  const workspace = reviewWorkspace(page);
  const preview = workspace.getByRole('region', { name: '视频预览', exact: true });
  const frame = preview.locator('.review-video-preview__frame');
  await expect(preview.getByRole('button', { name: '打开大视频预览' })).toBeVisible();
  expect((await frame.boundingBox())!.width).toBeGreaterThanOrEqual(520);
  const editor = workspace.getByRole('region', { name: '当前句编辑', exact: true });
  for (const label of ['确认并下一句', '拆分', '合并下一句'])
    await expect(editor.getByRole('button', { name: label, exact: true })).toBeInViewport();

  const columnHandle = workspace.getByRole('separator', {
    name: '调整视频与句子表的分栏宽度',
    exact: true,
  });
  const initialColumn = Number(await columnHandle.getAttribute('aria-valuenow'));
  expect(Number(await columnHandle.getAttribute('aria-valuemax'))).toBe(initialColumn);
  const columnBounds = await columnHandle.boundingBox();
  expect(columnBounds).toBeTruthy();
  await page.mouse.move(columnBounds!.x + 4, columnBounds!.y + 30);
  await page.mouse.down();
  await expect(columnHandle).toHaveAttribute('data-start', /^\d+$/);
  const dragStartColumn = Number(await columnHandle.getAttribute('data-start'));
  await page.mouse.move(columnBounds!.x - 46, columnBounds!.y + 30);
  await page.mouse.up();
  await expect
    .poll(async () => Number(await columnHandle.getAttribute('aria-valuenow')))
    .toBe(dragStartColumn - 50);
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('listening.transcript-review.layout.v2')))
    .toBe(JSON.stringify({ videoWidth: dragStartColumn - 50 }));

  // Volume belongs to the audio clock that drives the silent picture, and it is remembered.
  const volume = preview.getByRole('slider', { name: '音量', exact: true });
  await expect(volume).toHaveValue('100');
  await volume.focus();
  for (let step = 0; step < 12; step += 1) await page.keyboard.press('ArrowLeft');
  await expect(volume).toHaveAttribute('aria-valuetext', '40%');
  await preview.getByRole('button', { name: '静音', exact: true }).click();
  await expect(preview.getByRole('button', { name: '取消静音', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(volume).toHaveAttribute('aria-valuetext', '已静音');
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem('listening.transcript-review.playback.v1')),
    )
    .toBe(JSON.stringify({ volume: 0.4, muted: true }));

  await frame.dblclick();
  const floating = page.getByRole('dialog', { name: '大视频预览', exact: true });
  await expect(floating).toBeVisible();
  expect(await floating.evaluate((element) => element instanceof HTMLDialogElement)).toBe(true);
  const floatingClose = floating.getByRole('button', { name: '关闭大视频预览', exact: true });
  await expect(floatingClose).toBeFocused();
  const floatingBefore = await floating.boundingBox();
  const floatingHeading = floating.locator('.review-video-preview__floating-heading');
  const headingBounds = await floatingHeading.boundingBox();
  expect(floatingBefore).toBeTruthy();
  expect(headingBounds).toBeTruthy();
  await page.mouse.move(headingBounds!.x + 140, headingBounds!.y + 15);
  await page.mouse.down();
  await page.mouse.move(headingBounds!.x + 190, headingBounds!.y + 45);
  await page.mouse.up();
  await expect
    .poll(async () => (await floating.boundingBox())!.x)
    .toBeGreaterThan(floatingBefore!.x);
  const playhead = workspace.getByRole('slider', { name: '播放头', exact: true });
  await playhead.press('Home');
  await playhead.press('Shift+ArrowRight');
  await playhead.press('Shift+ArrowRight');
  await expect(floating).toHaveAttribute('data-position-ms', '2000');
  await expect
    .poll(() =>
      floating.locator('video').evaluate((element) => (element as HTMLVideoElement).currentTime),
    )
    .toBeCloseTo(2, 1);
  await floatingClose.click();
  await expect(floating).toHaveCount(0);
  await expect(frame).toBeFocused();
  await frame.dblclick();
  await expect(floating).toBeVisible();
  await floating.evaluate((element) => (element as HTMLDialogElement).focus());
  await page.keyboard.press('Escape');
  await expect(floating).toHaveCount(0);
  await expect(frame).toBeFocused();

  await page.reload();
  const restored = reviewWorkspace(page);
  await expect(
    restored.getByRole('separator', { name: '调整视频与句子表的分栏宽度' }),
  ).toHaveAttribute('aria-valuenow', String(dragStartColumn - 50));
  const restoredPreview = restored.getByRole('region', { name: '视频预览', exact: true });
  await expect(restoredPreview.getByRole('slider', { name: '音量' })).toHaveAttribute(
    'aria-valuetext',
    '已静音',
  );
  await restoredPreview.getByRole('button', { name: '取消静音', exact: true }).click();
  await expect(restoredPreview.getByRole('slider', { name: '音量' })).toHaveValue('40');
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(
    restored.getByRole('separator', { name: '调整视频与句子表的分栏宽度' }),
  ).toBeHidden();
});

test('the translation split proposal remains confirmable after narrowing the video column', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const material = await importReadyMaterial(
    page,
    '拖动分栏后确认译文拆分',
    'One two three four.\n\nAnother simple sentence.',
    false,
  );
  const detail = (await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json())
    .data;
  const at = new Date().toISOString();
  await page.route(`**/api/v1/revisions/${material.revisionId}/translations`, (route) =>
    route.fulfill({
      json: {
        data: {
          revisionId: material.revisionId,
          language: 'zh-CN',
          model: { configured: false, name: null },
          items: [
            {
              segmentId: detail.segments[0].id,
              text: '这是前半句，这是后半句。',
              source: 'subtitle',
              version: 1,
              updatedAt: at,
            },
          ],
        },
      },
    }),
  );
  await page.route('**/api/v1/media/*/waveform', (route) =>
    route.fulfill({
      json: {
        data: { version: 1, peaksPerSecond: 2, durationMs: 8000, peaks: Array(16).fill(128) },
      },
    }),
  );
  await page.goto(`/materials/${material.materialId}/edit?revision=${material.revisionId}`);
  const workspace = reviewWorkspace(page);
  const columnHandle = workspace.getByRole('separator', {
    name: '调整视频与句子表的分栏宽度',
    exact: true,
  });
  // The timeline loads lazily; measure the video column once it has taken its final height.
  const playhead = workspace.getByRole('slider', { name: '播放头', exact: true });
  await expect(playhead).toBeVisible();
  const columnStart = Number(await columnHandle.getAttribute('aria-valuenow'));
  const columnBounds = await columnHandle.boundingBox();
  expect(columnBounds).toBeTruthy();
  await page.mouse.move(columnBounds!.x + 4, columnBounds!.y + 30);
  await page.mouse.down();
  await page.mouse.move(columnBounds!.x - 61, columnBounds!.y + 30);
  await page.mouse.up();
  await expect
    .poll(async () => Number(await columnHandle.getAttribute('aria-valuenow')))
    .toBe(columnStart - 65);

  await playhead.press('Home');
  await playhead.press('Shift+ArrowRight');
  await playhead.press('Shift+ArrowRight');
  await workspace.focus();
  await page.keyboard.press('s');
  const editor = workspace.getByRole('region', { name: '当前句编辑', exact: true });
  await expect(editor.getByRole('group', { name: '译文拆分提议' })).toBeVisible();
  await expect(editor.getByRole('button', { name: '确认译文拆分', exact: true })).toBeInViewport();
  await editor.getByRole('button', { name: '确认译文拆分', exact: true }).click();
  await expect(editor.getByRole('group', { name: '译文拆分提议' })).toHaveCount(0);
  await expect(editor.getByLabel('本句中文译文', { exact: true })).toHaveValue('这是后半句。');
  await workspace.getByRole('option', { name: '选择第 1 句', exact: true }).click();
  await expect(editor.getByLabel('本句中文译文', { exact: true })).toHaveValue('这是前半句，');
});

test('the editor keeps its primary actions visible with every review notice present', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const imported = await importReadyMaterial(
    page,
    'LTT review with stacked task notices',
    'Fixture source.',
    false,
  );
  const { materialId, revisionId } = imported;
  const original = (await (await page.request.get('/api/v1/materials/' + materialId)).json()).data;
  const english = Array.from(
    { length: 12 },
    (_, index) =>
      'Sentence ' +
      String(index + 1).padStart(2, '0') +
      ' contains a detailed LTT product update and a long source description for transcript review.',
  );
  const segments = english.map((text, index) => ({
    ...original.segments[0],
    id: 'stacked_notice_' + (index + 1),
    revisionId,
    ordinal: index,
    text,
    textStartOffset: index * 100,
    textEndOffset: index * 100 + text.length,
    timeStartMs: index * 5000,
    timeEndMs: index * 5000 + 4500,
    alignmentStatus: 'needs_review',
    excludedFromExercises: false,
  }));
  let detail = {
    ...original,
    material: { ...original.material, durationMs: 60_000 },
    revision: { ...original.revision, correctedText: english.join('\n\n'), status: 'needs_review' },
    segments,
  };
  await page.route(
    (url) => url.pathname === '/api/v1/materials/' + materialId,
    (route) => route.fulfill({ json: { data: detail } }),
  );
  await page.route('**/api/v1/revisions/' + revisionId + '/translations', (route) =>
    route.fulfill({
      json: {
        data: {
          revisionId,
          language: 'zh-CN',
          model: { configured: false, name: null },
          items: segments.map((segment, index) => ({
            segmentId: segment.id,
            text: '第 ' + (index + 1) + ' 句：LTT 对应产品说明的中文翻译。',
            source: 'subtitle',
            version: 1,
            updatedAt: '2026-10-31T00:00:00.000Z',
          })),
        },
      },
    }),
  );
  await page.route('**/api/v1/revisions/' + revisionId, async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    const update = route.request().postDataJSON();
    detail = {
      ...detail,
      revision: {
        ...detail.revision,
        correctedText: update.correctedText,
        version: detail.revision.version + 1,
        status: 'needs_review',
      },
    };
    await route.fulfill({
      json: {
        data: {
          id: revisionId,
          version: detail.revision.version,
          status: detail.revision.status,
        },
      },
    });
  });
  await mockReviewMedia(page, materialId, 60_000);

  const completedOcr: TaskSummary = {
    id: 'stacked-notice-ocr',
    type: 'subtitle_ocr',
    status: 'needs_review',
    stage: '识别完成',
    createdAt: '2026-10-31T10:00:00.000Z',
    updatedAt: '2026-10-31T10:01:00.000Z',
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    historyCount: 1,
    inputSummary: { materialId },
    outputSummary: {
      shape: 'object',
      byteLength: 0,
      fields: {
        materialId,
        revisionId: 'stacked-notice-result',
        segmentCount: 12,
        lowConfidenceCount: 3,
        translationCount: 12,
      },
    },
    checkpointSummary: {},
  };
  await page.route('**/api/v1/jobs', (route) =>
    route.fulfill({ json: { data: [completedOcr], requestId: 'viewport-stacked' } }),
  );
  await page.route('**/api/v1/jobs/' + completedOcr.id + '?view=summary', (route) =>
    route.fulfill({ json: { data: completedOcr, requestId: 'viewport-stacked' } }),
  );
  await page.goto('/materials/' + materialId + '/edit?step=transcript&revision=' + revisionId);

  const workspace = reviewWorkspace(page);
  const editor = workspace.getByRole('region', { name: '当前句编辑', exact: true });
  await expect(page.locator('.transcript-task-banner')).toContainText('识别已完成');
  await expect(page.getByText('识别与清洗详情', { exact: true })).toBeVisible();
  await expect(
    workspace.getByRole('status').filter({ hasText: '时间范围待试听确认' }),
  ).toBeVisible();

  await editor.getByRole('button', { name: '确认并下一句', exact: true }).click();
  await expect(page.getByText('本句已确认并保存，继续处理下一句。', { exact: true })).toBeVisible();
  // The list is virtual and shares its height with the video, so bring the tenth row in first.
  await workspace
    .getByTestId('review-sentence-viewport')
    .evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
  await workspace.getByRole('option', { name: '选择第 10 句', exact: true }).click();
  await editor.getByRole('button', { name: '合并下一句', exact: true }).click();
  await expect(workspace.locator(':scope > .notice[role="status"]')).toContainText('已合并下一句');
  await expect(workspace.getByRole('region', { name: '译文任务', exact: true })).toContainText(
    '11 / 11 句',
  );
  const preview = workspace.getByRole('region', { name: '视频预览', exact: true });
  const previewFrame = preview.locator('.review-video-preview__frame');
  await expect(preview).toBeVisible();
  await expect(previewFrame).toBeVisible();
  const requiredFields = [
    editor.getByLabel('本句原文', { exact: true }),
    editor.getByLabel('本句中文译文', { exact: true }),
    editor.getByLabel('本句开始时间', { exact: true }),
    editor.getByLabel('本句结束时间', { exact: true }),
  ];
  const requiredActions = [
    editor.getByRole('button', { name: '确认并下一句', exact: true }),
    editor.getByRole('button', { name: '拆分', exact: true }),
    editor.getByRole('button', { name: '合并下一句', exact: true }),
  ];
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollHeight))
    .toBeLessThanOrEqual(900);
  const editorBounds = await editor.boundingBox();
  const editorColumnBounds = await workspace
    .locator('.transcript-review-workspace__main')
    .boundingBox();
  expect(editorBounds).toBeTruthy();
  expect(editorColumnBounds).toBeTruthy();
  expect(editorBounds!.y).toBeGreaterThanOrEqual(editorColumnBounds!.y - 1);
  expect(editorBounds!.y + editorBounds!.height).toBeLessThanOrEqual(
    editorColumnBounds!.y + editorColumnBounds!.height + 1,
  );
  for (const control of [...requiredFields, ...requiredActions]) {
    const bounds = await control.boundingBox();
    expect(bounds).toBeTruthy();
    expect(bounds!.y).toBeGreaterThanOrEqual(editorBounds!.y - 1);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(
      editorBounds!.y + editorBounds!.height + 1,
    );
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(
      editorColumnBounds!.y + editorColumnBounds!.height + 1,
    );
    await expect(control).toBeInViewport();
  }

  const assertTimelineInViewport = async () => {
    const timeline = workspace.getByRole('region', { name: '文稿底部时间轴' });
    const waveform = timeline.locator('.alignment-waveform-frame');
    const playhead = timeline.getByTestId('audio-playhead');
    const timelineBounds = await timeline.boundingBox();
    const visibleTimelineHeight = await timeline.evaluate((element) => element.clientHeight);
    expect(timelineBounds).toBeTruthy();
    for (const control of [waveform, playhead]) {
      const bounds = await control.boundingBox();
      expect(bounds).toBeTruthy();
      expect(bounds!.y).toBeGreaterThanOrEqual(timelineBounds!.y - 1);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(
        timelineBounds!.y + visibleTimelineHeight + 1,
      );
      expect(bounds!.y).toBeGreaterThanOrEqual(0);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(900);
    }
  };

  await assertTimelineInViewport();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollHeight))
    .toBeLessThanOrEqual(900);
  for (const control of [...requiredFields, ...requiredActions]) {
    await expect(control).toBeInViewport();
  }

  const frameBounds = await previewFrame.boundingBox();
  expect(frameBounds!.y + frameBounds!.height).toBeLessThanOrEqual(editorBounds!.y);
});
