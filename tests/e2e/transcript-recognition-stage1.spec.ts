import { expect, test } from '@playwright/test';
import { mockTranscriptCapabilities, openOcrDialog } from './transcript-workspace-fixtures';

const frame = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkaGj4DwAFhAKAjM1mJgAAAABJRU5ErkJggg==',
  'base64',
);

function wav() {
  const samples = 8000 * 2;
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(samples * 2, 40);
  return bytes;
}

test('acquisition metadata, imported caption actions, and OCR presets stay grouped', async ({
  page,
}) => {
  const scriptRequests = new Set<string>();
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith('.js')) scriptRequests.add(url.pathname);
  });
  const imported = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: '识别工作区交互回归',
      audio: { name: 'fixture.wav', mimeType: 'audio/wav', buffer: wav() },
    },
  });
  expect(imported.ok()).toBeTruthy();
  const { materialId } = (await imported.json()).data;
  const detailPath = `/api/v1/materials/${materialId}`;
  const sourceUrl = 'https://www.bilibili.com/video/BV1fixture';

  await page.route(
    (url) => url.pathname === detailPath,
    async (route) => {
      const response = await route.fetch();
      const payload = await response.json();
      payload.data.material.sourceUrl = sourceUrl;
      payload.data.material.durationMs = 590_000;
      await route.fulfill({ response, json: payload });
    },
  );
  await mockTranscriptCapabilities(page);
  await page.route(`**/api/v1/materials/${materialId}/video-source`, (route) =>
    route.fulfill({
      json: {
        data: {
          materialId,
          status: 'ready',
          width: 1280,
          height: 720,
          durationMs: 590_000,
          reason: null,
          sourceUrl,
          fetchJobId: null,
        },
      },
    }),
  );
  await page.route(`**/api/v1/materials/${materialId}/video-source/frame**`, (route) =>
    route.fulfill({ contentType: 'image/png', body: frame }),
  );
  let finishDetection: () => void = () => {};
  const detectionReady = new Promise<void>((resolve) => {
    finishDetection = resolve;
  });
  await page.route(
    `**/api/v1/materials/${materialId}/subtitle-ocr/detect-region`,
    async (route) => {
      await detectionReady;
      await route.fulfill({
        json: {
          data: {
            region: { top: 0.72, bottom: 1, left: 0, right: 1 },
            confidence: 0.94,
            sampledFrames: 12,
            framesWithText: 12,
            warnings: [],
          },
        },
      });
    },
  );
  await page.route(`**/api/v1/materials/${materialId}/subtitle-ocr/preview`, (route) => {
    const request = route.request().postDataJSON();
    return route.fulfill({
      json: {
        data: {
          engine: 'local_bilingual',
          performance: { elapsedMs: 9000, processedFrames: 1, secondsPerFrame: 9 },
          warnings: [],
          frames: request.timestampsMs.map((atMs: number) => ({
            atMs,
            cropUrl: null,
            lines: [
              { language: 'en', text: 'A concise caption.', kept: true },
              { language: 'zh', text: '一条简洁字幕。', kept: true },
            ],
          })),
        },
      },
    });
  });
  await page.route('**/api/v1/imports/video-captions', (route) =>
    route.fulfill({
      json: {
        data: {
          status: 'no_captions',
          diagnostic: '没有可用的平台字幕。',
          selected: null,
          inventory: [],
        },
      },
    }),
  );

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/materials/${materialId}/edit?step=transcript`);
  const guide = page.locator('.transcript-acquisition');
  await expect(guide).toBeVisible();
  const acquisitionScripts = new Set(scriptRequests);
  await expect(
    page.locator('.transcript-review-workspace, .review-processing-drawer, .segment-editor'),
  ).toHaveCount(0);
  await expect(
    page.getByRole('heading', { name: /原文片段|当前句校对|导入与处理设置/ }),
  ).toHaveCount(0);
  await expect(guide.locator('.transcript-acquisition__heading')).toContainText('1280×720');
  await expect(guide.locator('.transcript-acquisition__heading')).toContainText('9:50');
  await expect(guide.locator('.transcript-acquisition__heading')).not.toContainText('10 分钟');

  const existingText = guide.locator('.transcript-acquisition__existing-option');
  await expect(existingText.locator('.transcript-acquisition__existing-actions')).toHaveCount(0);
  await existingText.getByRole('radio').check();
  const existingActions = existingText.locator('.transcript-acquisition__existing-actions');
  await expect(existingActions).toBeVisible();
  await expect(existingText.getByRole('button', { name: '检查视频字幕' })).toBeVisible();
  await expect(existingText.getByRole('button', { name: '粘贴或导入字幕文件' })).toBeVisible();
  const immersiveSummary = existingActions.locator('.video-caption-probe details > summary');
  await expect(immersiveSummary).toHaveText('从沉浸式翻译补充字幕');
  const actionHeights = await Promise.all([
    existingText
      .getByRole('button', { name: '检查视频字幕' })
      .evaluate((element) => element.getBoundingClientRect().height),
    existingText
      .getByRole('button', { name: '粘贴或导入字幕文件' })
      .evaluate((element) => element.getBoundingClientRect().height),
    immersiveSummary.evaluate((element) => element.getBoundingClientRect().height),
  ]);
  expect(Math.max(...actionHeights) - Math.min(...actionHeights)).toBeLessThanOrEqual(2);
  const copyBounds = (await existingText
    .locator('.transcript-acquisition__choice-copy')
    .boundingBox())!;
  const checkBounds = (await existingText
    .getByRole('button', { name: '检查视频字幕' })
    .boundingBox())!;
  expect(Math.abs(checkBounds.x - copyBounds.x)).toBeLessThanOrEqual(2);
  await existingText.getByRole('button', { name: '检查视频字幕' }).click();
  await expect(existingText.getByRole('region', { name: '视频字幕检查' })).toContainText(
    '没有可用的平台字幕。',
  );
  await expect(existingText.getByText('从沉浸式翻译补充字幕')).toBeVisible();

  const dialog = await openOcrDialog(page);
  await expect.poll(() => scriptRequests.size).toBeGreaterThan(acquisitionScripts.size);
  await expect(existingText.locator('.transcript-acquisition__existing-actions')).toHaveCount(0);
  await expect(dialog.getByText('A concise caption.')).toBeVisible();
  await expect(dialog.getByText('一条简洁字幕。')).toBeVisible();
  // A cold single-frame preview must not replace calibrated parallel whole-task speed.
  await expect(dialog.getByText('本地 CPU 约 2 分 57 秒', { exact: true })).toBeVisible();
  const presets = dialog.getByRole('group', { name: '常用字幕位置' });
  await presets.getByRole('button', { name: '顶部', exact: true }).click();
  finishDetection();
  await expect(guide.locator('.transcript-acquisition__image-status')).toContainText('抽样 12 帧');
  await expect(presets.getByRole('button', { name: '顶部', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await presets.getByRole('button', { name: '自动检测', exact: true }).click();
  await expect(presets.getByRole('button', { name: '自动检测' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(presets.getByRole('button', { name: '底部双行' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await presets.getByRole('button', { name: '顶部' }).click();
  await expect(presets.getByRole('button', { name: '顶部' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(dialog.locator('.transcript-ocr-dialog__sample-list button')).toHaveCount(6);
});
