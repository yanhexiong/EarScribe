import { expect, test, type Page, type Route } from '@playwright/test';
import type { TaskRecord } from '@listening/contracts';
import { taskReadRoute, taskSummary } from './task-fixtures';
import { mockTranscriptCapabilities, openOcrDialog } from './transcript-workspace-fixtures';

const frame = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkaGj4DwAFhAKAjM1mJgAAAABJRU5ErkJggg==',
  'base64',
);
const DURATION_MS = 8000;
const DETECTED_REGION = { left: 0.2, right: 0.8, top: 0.3, bottom: 0.7 };

const ok = (route: Route, data: unknown) =>
  route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data }) });

function audio() {
  const bytes = Buffer.alloc(44 + 8000 * 8 * 2);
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
  bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}

async function createMaterial(page: Page) {
  const response = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: '字幕区域拖动验证',
      format: 'srt',
      text: '1\n00:00:00,000 --> 00:00:08,000\nWe have two dogs.\n',
      audio: { name: 'region.wav', mimeType: 'audio/wav', buffer: audio() },
    },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).data.materialId as string;
}

function record(materialId: string, status: TaskRecord['status']): TaskRecord {
  const now = new Date().toISOString();
  return {
    id: 'region-task',
    type: 'subtitle_ocr',
    status,
    stage: status === 'queued' ? '排队' : '完成',
    input: { materialId },
    createdAt: now,
    updatedAt: now,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    checkpoints: {},
    history: [],
    events: [],
  };
}

for (const width of [1440, 390, 320]) {
  test(`subtitle region moves and resizes at ${width}px without overflow`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    const materialId = await createMaterial(page);
    await mockTranscriptCapabilities(page);
    await page.route(`**/api/v1/materials/${materialId}/video-source`, (route) =>
      ok(route, {
        materialId,
        status: 'ready',
        width: 1280,
        height: 720,
        durationMs: DURATION_MS,
        sourceUrl: null,
        fetchJobId: null,
        reason: null,
      }),
    );
    const frameTimes: number[] = [];
    await page.route(`**/api/v1/materials/${materialId}/video-source/frame**`, (route) => {
      const atMs = Number(new URL(route.request().url()).searchParams.get('atMs'));
      frameTimes.push(atMs);
      return route.fulfill({ contentType: 'image/png', body: frame });
    });
    let detectionCalls = 0;
    await page.route(`**/api/v1/materials/${materialId}/subtitle-ocr/detect-region`, (route) => {
      detectionCalls += 1;
      return ok(route, {
        region: DETECTED_REGION,
        confidence: 0.94,
        sampledFrames: 12,
        framesWithText: 9,
        warnings: [],
      });
    });

    let previewRegion: unknown;
    let slowPreviewStarted!: () => void;
    const slowStarted = new Promise<void>((resolve) => (slowPreviewStarted = resolve));
    let releaseSlowPreview!: () => void;
    const slowResponse = new Promise<void>((resolve) => (releaseSlowPreview = resolve));
    let delayNextSample = false;
    await page.route(`**/api/v1/materials/${materialId}/subtitle-ocr/preview`, async (route) => {
      const input = route.request().postDataJSON();
      let holdResponse = false;
      if (input.timestampsMs.length === 6 && delayNextSample) {
        delayNextSample = false;
        holdResponse = true;
        previewRegion = input.region;
        slowPreviewStarted();
        await slowResponse;
      }
      const singleFrame = input.timestampsMs.length === 1;
      try {
        await ok(route, {
          engine: input.engine,
          warnings: [],
          performance: {
            elapsedMs: 120,
            processedFrames: input.timestampsMs.length,
            secondsPerFrame: 0.12,
          },
          frames: input.timestampsMs.map((atMs: number, index: number) => ({
            atMs,
            cropUrl: null,
            lines: [
              {
                text:
                  singleFrame && input.region.top === DETECTED_REGION.top
                    ? 'Old preview text.'
                    : 'Fresh preview text.',
                language: 'en',
                confidence: 0.9,
                kept: true,
              },
            ].filter(() => index === 0),
          })),
        });
      } catch {
        if (!holdResponse) throw new Error('Unexpected preview route failure');
      }
    });

    await page.goto(`/materials/${materialId}/edit?step=transcript`);
    const dialog = await openOcrDialog(page);
    const stage = dialog.locator('.transcript-ocr-dialog__stage');
    const stageBounds = (await stage.boundingBox())!;
    const pointerGeometryPx = 11 / 2 + 2 + 1;
    const xTolerance = pointerGeometryPx / stageBounds.width + 0.001;
    const yTolerance = pointerGeometryPx / stageBounds.height + 0.001;
    const expectNear = (actual: number, expected: number, tolerance: number) =>
      expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance);
    const region = dialog.getByTestId('ocr-region');
    const presets = dialog.getByRole('group', { name: '常用字幕位置' });
    const read = async () =>
      region.evaluate((element) => {
        const round = (value: number) => Math.round(value * 1000) / 1000;
        const left = Number.parseFloat(element.style.left) / 100;
        const top = Number.parseFloat(element.style.top) / 100;
        return {
          left,
          right: round(left + Number.parseFloat(element.style.width) / 100),
          top,
          bottom: round(top + Number.parseFloat(element.style.height) / 100),
        };
      });
    const detect = async () => {
      const previousCalls = detectionCalls;
      await presets.getByRole('button', { name: '自动检测' }).click();
      await expect.poll(() => detectionCalls).toBe(previousCalls + 1);
      await expect.poll(read).toEqual(DETECTED_REGION);
    };
    const drag = async (action: string, dx: number, dy: number) => {
      await stage.scrollIntoViewIfNeeded();
      const bounds = (await stage.boundingBox())!;
      const target = (await dialog.locator(`[data-region-action="${action}"]`).boundingBox())!;
      await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2);
      await page.mouse.down();
      await page.mouse.move(
        target.x + target.width / 2 + dx * bounds.width,
        target.y + target.height / 2 + dy * bounds.height,
        { steps: 5 },
      );
      await page.mouse.up();
    };

    await detect();
    await expect(presets.getByRole('button', { name: '底部双行' })).toBeVisible();
    await presets.getByRole('button', { name: '底部单行' }).click();
    expect(await read()).toEqual({ left: 0, right: 1, top: 0.84, bottom: 1 });
    await detect();

    await drag('move', 0.05, -0.1);
    const moved = await read();
    expect(moved.left).toBeGreaterThan(DETECTED_REGION.left);
    expect(moved.top).toBeLessThan(DETECTED_REGION.top);
    expectNear(moved.left, 0.25, xTolerance);
    expectNear(moved.right, 0.85, xTolerance);
    expectNear(moved.top, 0.2, yTolerance);
    expectNear(moved.bottom, 0.6, yTolerance);
    expect(moved.right - moved.left).toBeCloseTo(0.6, 2);
    expect(moved.bottom - moved.top).toBeCloseTo(0.4, 2);
    for (const direction of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
      await detect();
      await drag(
        direction,
        direction.includes('w') ? 0.04 : direction.includes('e') ? -0.04 : 0,
        direction.includes('n') ? 0.04 : direction.includes('s') ? -0.04 : 0,
      );
      const resized = await read();
      if (direction.includes('w')) expect(resized.left).toBeGreaterThan(0.2);
      if (direction.includes('e')) expect(resized.right).toBeLessThan(0.8);
      if (direction.includes('n')) expect(resized.top).toBeGreaterThan(0.3);
      if (direction.includes('s')) expect(resized.bottom).toBeLessThan(0.7);
      expectNear(resized.left, direction.includes('w') ? 0.24 : 0.2, xTolerance);
      expectNear(resized.right, direction.includes('e') ? 0.76 : 0.8, xTolerance);
      expectNear(resized.top, direction.includes('n') ? 0.34 : 0.3, yTolerance);
      expectNear(resized.bottom, direction.includes('s') ? 0.66 : 0.7, yTolerance);
    }

    await detect();
    await drag('move', -1, -1);
    expect(await read()).toEqual({ left: 0, right: 0.6, top: 0, bottom: 0.4 });
    await detect();
    await drag('e', -1, 0);
    expect((await read()).right).toBe(0.3);

    await detect();
    const move = dialog.getByRole('button', { name: '移动字幕选区', exact: true });
    await move.focus();
    await page.keyboard.press('Shift+ArrowRight');
    const adjusted = await read();
    expect(adjusted.left).toBeGreaterThan(0.2);
    expect(adjusted.right - adjusted.left).toBeCloseTo(0.6, 3);

    await expect.poll(() => frameTimes.length).toBeGreaterThan(0);
    expect(frameTimes.every((atMs) => atMs >= 0 && atMs < DURATION_MS)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );

    await expect(dialog.getByRole('button', { name: '检查6帧识别结果' })).toBeEnabled();
    delayNextSample = true;
    await dialog.getByRole('button', { name: '检查6帧识别结果' }).click();
    await slowStarted;
    expect(previewRegion).toEqual(adjusted);
    const abortedSample = page.waitForEvent('requestfailed', (request) =>
      request.url().includes('/subtitle-ocr/preview'),
    );
    await move.focus();
    await page.keyboard.press('ArrowDown');
    const finalRegion = await read();
    await abortedSample;
    releaseSlowPreview();
    await expect(dialog.getByText('Old preview text.')).toHaveCount(0);
    await expect(dialog.getByText('Fresh preview text.')).toBeVisible();

    let taskRegion: unknown;
    const queuedTask = record(materialId, 'queued');
    await page.route(`**/api/v1/materials/${materialId}/subtitle-ocr`, (route) => {
      taskRegion = route.request().postDataJSON().region;
      return ok(route, queuedTask);
    });
    await page.route(taskReadRoute(queuedTask.id), (route) => ok(route, taskSummary(queuedTask)));
    await page.route(
      (url) => new URL(url).pathname === '/api/v1/jobs',
      (route) => ok(route, []),
    );
    await dialog.getByRole('button', { name: '开始识别', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(taskRegion).toEqual(finalRegion);
  });
}
