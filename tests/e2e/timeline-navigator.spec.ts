import { expect, test, type Page, type Locator } from '@playwright/test';
import { formatTimecode } from '../../apps/web/src/lib/timecode';

async function openTimeline(page: Page) {
  const audio = Buffer.alloc(44 + 8000 * 90 * 2);
  audio.write('RIFF', 0);
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(8000, 24);
  audio.writeUInt32LE(16000, 28);
  audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34);
  audio.write('data', 36);
  audio.writeUInt32LE(audio.length - 44, 40);
  const text = 'We can listen carefully and choose the right words.';
  const imported = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: '范围条与播放头填入',
      format: 'text',
      text,
      audio: { name: 'navigator.wav', mimeType: 'audio/wav', buffer: audio },
    },
  });
  expect(imported.ok()).toBeTruthy();
  const { materialId } = (await imported.json()).data;
  const revision = await page.request.post(`/api/v1/materials/${materialId}/revisions`, {
    data: {
      correctedText: text,
      transcriptKind: 'provided',
      status: 'needs_review',
      segments: [
        {
          text,
          textStartOffset: 0,
          textEndOffset: text.length,
          timeStartMs: 3000,
          timeEndMs: 20000,
          alignmentStatus: 'manual',
        },
      ],
    },
  });
  expect(revision.ok()).toBeTruthy();
  const { id } = (await revision.json()).data;
  await page.goto(`/materials/${materialId}/edit?step=transcript&revision=${id}`);
  const workbench = page.getByRole('region', { name: '文稿校对工作区', exact: true });
  await expect(workbench.getByRole('button', { name: '播放音频', exact: true })).toBeEnabled();
  return workbench;
}

async function drag(page: Page, element: Locator, deltaX: number) {
  await element.scrollIntoViewIfNeeded();
  const box = (await element.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + deltaX, box.y + box.height / 2, { steps: 10 });
  await page.mouse.up();
}

async function readNavigatorRange(navigator: Locator) {
  return navigator.evaluate(
    (element) =>
      [
        Number(element.getAttribute('data-start-ms')),
        Number(element.getAttribute('data-end-ms')),
      ] as const,
  );
}

async function waitForStableNavigatorRange(navigator: Locator) {
  let previous: readonly [number, number] | null = null;
  let stableReads = 0;
  let stableRange: readonly [number, number] | null = null;
  await expect
    .poll(async () => {
      const current = await readNavigatorRange(navigator);
      if (previous && current[0] === previous[0] && current[1] === previous[1]) stableReads++;
      else stableReads = 0;
      previous = current;
      if (stableReads >= 2) stableRange = current;
      return stableReads;
    })
    .toBeGreaterThanOrEqual(2);
  return stableRange!;
}

test('playhead fills either timecode and the changes can be undone', async ({ page }) => {
  const workbench = await openTimeline(page);
  const playhead = workbench.getByRole('slider', { name: '播放头', exact: true });
  const wave = workbench.getByRole('group', { name: '音频波形与字幕时间轴' });
  await wave.scrollIntoViewIfNeeded();
  const width = (await wave.boundingBox())!.width;
  await drag(page, playhead, width * 0.1);
  const startMs = Number(await playhead.getAttribute('aria-valuenow'));
  await workbench.focus();
  await page.keyboard.press('[');
  await expect(workbench.getByLabel('本句开始时间', { exact: true })).toHaveValue(
    formatTimecode(startMs),
  );
  const startInput = workbench.getByLabel('本句开始时间', { exact: true });
  await startInput.fill('1:99');
  await startInput.press('Tab');
  await expect(startInput).toHaveAttribute('aria-invalid', 'true');
  await workbench.focus();
  await page.keyboard.press('[');
  await expect(startInput).toHaveValue(formatTimecode(startMs));
  await expect(startInput).toHaveAttribute('aria-invalid', 'false');
  await page.keyboard.press('Control+z');
  await expect(workbench.getByLabel('本句开始时间', { exact: true })).toHaveValue('0:03.000');
  await drag(page, playhead, width * 0.2);
  const endMs = Number(await playhead.getAttribute('aria-valuenow'));
  await workbench.focus();
  await page.keyboard.press(']');
  await expect(workbench.getByLabel('本句结束时间', { exact: true })).toHaveValue(
    formatTimecode(endMs),
  );
  await page.keyboard.press('Control+z');
  await expect(workbench.getByLabel('本句结束时间', { exact: true })).toHaveValue('0:20.000');
});

test('navigator pans and resizes the viewport without changing subtitle timing or playback', async ({
  page,
}) => {
  const workbench = await openTimeline(page);
  const navigator = workbench.getByRole('group', { name: '时间轴显示范围导航', exact: true });
  const range = async () =>
    [
      Number(await navigator.getAttribute('data-start-ms')),
      Number(await navigator.getAttribute('data-end-ms')),
    ] as const;
  await navigator.scrollIntoViewIfNeeded();
  const [start, end] = await range();
  const width = (await navigator.boundingBox())!.width;
  const playhead = workbench.getByRole('slider', { name: '播放头', exact: true });
  const position = await playhead.getAttribute('aria-valuenow');
  await drag(
    page,
    workbench.getByRole('slider', { name: '移动显示范围', exact: true }),
    width * 0.15,
  );
  await expect.poll(async () => (await range())[0]).toBeGreaterThan(start + 5000);
  const panned = await range();
  expect(Math.abs(panned[1]! - panned[0]! - (end! - start!))).toBeLessThan(100);
  await drag(
    page,
    workbench.getByRole('slider', { name: '显示范围终点', exact: true }),
    -width * 0.08,
  );
  await expect
    .poll(async () => {
      const [a, b] = await range();
      return b! - a!;
    })
    .toBeLessThan(end! - start! - 3000);
  const shorter = await range();
  await workbench.getByRole('slider', { name: '显示范围起点', exact: true }).press('ArrowRight');
  await expect.poll(async () => (await range())[0]).toBeGreaterThan(shorter[0]!);
  await expect(workbench.getByLabel('本句开始时间', { exact: true })).toHaveValue('0:03.000');
  await expect(workbench.getByLabel('本句结束时间', { exact: true })).toHaveValue('0:20.000');
  await expect(workbench.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
  await workbench.getByRole('button', { name: '全长', exact: true }).click();
  await expect(playhead).toHaveAttribute('aria-valuenow', position!);
  await expect.poll(async () => (await range())[0]).toBeLessThan(100);
  await expect.poll(async () => (await range())[1]).toBeGreaterThan(89900);
  await page.setViewportSize({ width: 390, height: 900 });
  await expect(navigator).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('turning follow off keeps a manually panned view in place while audio plays', async ({
  page,
}) => {
  const workbench = await openTimeline(page);
  const navigator = workbench.getByRole('group', { name: '时间轴显示范围导航', exact: true });
  await navigator.scrollIntoViewIfNeeded();
  const width = (await navigator.boundingBox())!.width;
  await drag(
    page,
    workbench.getByRole('slider', { name: '移动显示范围', exact: true }),
    width * 0.35,
  );
  const start = Number(await navigator.getAttribute('data-start-ms'));
  const end = Number(await navigator.getAttribute('data-end-ms'));
  await workbench.getByRole('button', { name: '跟随播放头', exact: true }).click();
  await expect(workbench.getByRole('button', { name: '跟随播放头', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await workbench.getByRole('button', { name: '播放音频', exact: true }).click();
  await expect(workbench.locator('.alignment-playhead')).not.toHaveText('0:03.0');
  expect(Math.abs(Number(await navigator.getAttribute('data-start-ms')) - start)).toBeLessThan(100);
  expect(Math.abs(Number(await navigator.getAttribute('data-end-ms')) - end)).toBeLessThan(100);
  await workbench.getByRole('button', { name: '暂停音频', exact: true }).click();
});

test('playback follows the head after navigator pan and zoom, without a second scrollbar', async ({
  page,
}) => {
  const workbench = await openTimeline(page);
  const navigator = workbench.getByRole('group', { name: '时间轴显示范围导航', exact: true });
  await navigator.scrollIntoViewIfNeeded();
  await waitForStableNavigatorRange(navigator);
  const width = (await navigator.boundingBox())!.width;
  await drag(
    page,
    workbench.getByRole('slider', { name: '移动显示范围', exact: true }),
    width * 0.35,
  );
  const [start] = await readNavigatorRange(navigator);
  // Narrow to half a second, so actual playback must cross multiple viewport boundaries.
  await workbench.getByRole('slider', { name: '显示范围终点', exact: true }).press('Home');
  const [zoomStart, zoomEnd] = await waitForStableNavigatorRange(navigator);
  const span = zoomEnd - zoomStart;
  expect(span).toBeGreaterThan(0);
  expect(span).toBeLessThan(700);
  const scroll = workbench.locator('[part="scroll"]');
  await expect(scroll).toHaveCSS('scrollbar-width', 'none');
  await expect(workbench.getByRole('button', { name: '跟随播放头', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await workbench.getByRole('button', { name: '播放音频', exact: true }).click();
  await expect
    .poll(async () => Number(await navigator.getAttribute('data-start-ms')))
    .toBeLessThan(start - 1000);
  const firstStart = Number(await navigator.getAttribute('data-start-ms'));
  await expect
    .poll(async () => Number(await navigator.getAttribute('data-start-ms')))
    .toBeGreaterThan(firstStart + 500);
  await workbench.getByRole('button', { name: '暂停音频', exact: true }).click();
  const [afterStart, afterEnd] = await readNavigatorRange(navigator);
  const head = workbench.getByRole('slider', { name: '播放头', exact: true });
  await expect(head).toBeVisible();
  const time = Number(await head.getAttribute('aria-valuenow'));
  expect(time).toBeGreaterThanOrEqual(afterStart);
  expect(time).toBeLessThanOrEqual(afterEnd);
  expect(Math.abs(afterEnd - afterStart - span)).toBeLessThan(50);
  await expect(workbench.getByLabel('本句开始时间', { exact: true })).toHaveValue('0:03.000');
  await expect(workbench.getByLabel('本句结束时间', { exact: true })).toHaveValue('0:20.000');
  await expect(workbench.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
});
