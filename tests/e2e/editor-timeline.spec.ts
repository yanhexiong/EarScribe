import { expect, test, type ElementHandle, type Page } from '@playwright/test';

declare global {
  interface Window {
    __editorAudioElements: HTMLAudioElement[];
  }
}

function wav(seconds: number) {
  const sampleRate = 8000;
  const sampleCount = sampleRate * seconds;
  const bytes = Buffer.alloc(44 + sampleCount * 2);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(sampleCount * 2, 40);
  for (let index = 0; index < sampleCount; index += 1) {
    bytes.writeInt16LE(
      Math.round(Math.sin((index / sampleRate) * 440 * 2 * Math.PI) * 1200),
      44 + index * 2,
    );
  }
  return bytes;
}

const lines = [
  { text: 'The first sentence begins here.', startMs: 3000, endMs: 10000 },
  { text: 'This sentence has no reliable time.', startMs: null, endMs: null },
  { text: 'The third sentence begins later.', startMs: 34000, endMs: 42000 },
  { text: 'The fourth sentence ends the recording.', startMs: 65000, endMs: 73000 },
];
const metadataText = 'Host: Morning edition.\n';
async function importTimedMaterial(
  page: Page,
  title: string,
  durationSeconds: number,
  bodyLines: typeof lines = lines,
) {
  const transcript = metadataText + bodyLines.map((line) => line.text).join('\n');
  const importedResponse = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title,
      format: 'text',
      text: transcript,
      audio: { name: 'timeline.wav', mimeType: 'audio/wav', buffer: wav(durationSeconds) },
    },
  });
  expect(importedResponse.ok()).toBeTruthy();
  const imported = (await importedResponse.json()).data as { materialId: string };
  const bodySegments = bodyLines.map((line) => {
    const textStartOffset = transcript.indexOf(line.text);
    return {
      text: line.text,
      textStartOffset,
      textEndOffset: textStartOffset + line.text.length,
      timeStartMs: line.startMs,
      timeEndMs: line.endMs,
      alignmentStatus: line.startMs == null ? 'unmatched' : 'manual',
    };
  });
  const revisionResponse = await page.request.post(
    '/api/v1/materials/' + imported.materialId + '/revisions',
    {
      data: {
        correctedText: transcript,
        transcriptKind: 'provided',
        status: 'needs_review',
        segments: [
          {
            text: metadataText,
            textStartOffset: 0,
            textEndOffset: metadataText.length,
            timeStartMs: 0,
            timeEndMs: 3000,
            alignmentStatus: 'manual',
            excludedFromExercises: true,
            metadata: {
              key: 'speaker',
              value: 'Host',
              ruleId: 'test-opening',
              ruleVersion: 1,
            },
          },
          ...bodySegments,
        ],
      },
    },
  );
  expect(revisionResponse.ok()).toBeTruthy();
  return imported.materialId;
}

async function observeAudioElements(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, '__editorAudioElements', { value: [] });
    const originalCreateElement = Document.prototype.createElement;
    Object.defineProperty(Document.prototype, 'createElement', {
      configurable: true,
      value: function (this: Document, tagName: string, options?: ElementCreationOptions) {
        const element = Reflect.apply(originalCreateElement, this, [
          tagName,
          options,
        ]) as HTMLElement;
        if (tagName.toLowerCase() === 'audio')
          window.__editorAudioElements.push(element as HTMLAudioElement);
        return element;
      },
    });
  });
}

async function playerHandle(page: Page): Promise<ElementHandle<HTMLAudioElement>> {
  const handle = (await page.evaluateHandle(() => window.__editorAudioElements[0])).asElement();
  if (!handle) throw new Error('WaveSurfer 没有创建音频元素');
  return handle as ElementHandle<HTMLAudioElement>;
}

async function seekPlayer(media: ElementHandle<HTMLAudioElement>, seconds: number) {
  await media.evaluate((audio, time) => {
    audio.currentTime = time;
    audio.dispatchEvent(new Event('seeking'));
    audio.dispatchEvent(new Event('timeupdate'));
    audio.dispatchEvent(new Event('seeked'));
  }, seconds);
}

async function visibleWindowScale(page: Page) {
  return page.locator('.alignment-waveform').evaluate((container) => {
    const waveHost = container.firstElementChild as HTMLElement | null;
    const scroll = waveHost?.shadowRoot?.querySelector<HTMLElement>('[part~="scroll"]');
    return scroll ? scroll.scrollWidth / scroll.clientWidth : 0;
  });
}

test('keeps a seconds-based local timeline, follows playback, and reuses its player', async ({
  page,
}) => {
  await observeAudioElements(page);
  const materialId = await importTimedMaterial(page, '局部音频时间轴', 75);
  await page.goto('/materials/' + materialId + '/edit?step=transcript');

  const editor = page.locator('.audio-alignment-editor');
  const waveform = editor.getByRole('group', { name: '音频波形与字幕时间轴' });
  await expect(editor.getByRole('button', { name: '播放音频', exact: true })).toBeEnabled({
    timeout: 20000,
  });
  await expect(editor.getByRole('button', { name: '30 秒' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(waveform).toHaveAttribute('data-window-seconds', '30');
  await expect.poll(async () => visibleWindowScale(page)).toBeGreaterThan(2.4);
  expect(await visibleWindowScale(page)).toBeLessThan(2.6);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => Math.abs((await visibleWindowScale(page)) - 2.5)).toBeLessThan(0.1);

  await editor.getByRole('button', { name: '15 秒' }).click();
  await expect(waveform).toHaveAttribute('data-window-seconds', '15');
  await expect.poll(async () => visibleWindowScale(page)).toBeGreaterThan(4.9);
  expect(await visibleWindowScale(page)).toBeLessThan(5.1);
  await editor.getByRole('button', { name: '60 秒' }).click();
  await expect(waveform).toHaveAttribute('data-window-seconds', '60');
  await expect.poll(async () => visibleWindowScale(page)).toBeGreaterThan(1.2);
  expect(await visibleWindowScale(page)).toBeLessThan(1.3);
  await editor.getByRole('button', { name: '全长' }).click();
  await expect(waveform).toHaveAttribute('data-window-seconds', '75');
  await expect.poll(async () => visibleWindowScale(page)).toBeGreaterThan(0.99);
  // WaveSurfer rounds bar widths to whole pixels, up to one bar beyond a narrow viewport.
  expect(await visibleWindowScale(page)).toBeLessThan(1.03);

  await editor.getByRole('button', { name: '30 秒' }).click();
  const media = await playerHandle(page);
  expect(await page.evaluate(() => window.__editorAudioElements.length)).toBe(1);
  await editor.getByRole('button', { name: '播放音频', exact: true }).click();
  await expect.poll(() => media.evaluate((audio) => !audio.paused)).toBe(true);

  await seekPlayer(media, 1.5);
  await expect(editor.locator('.alignment-current p')).toHaveText(lines[0]!.text);
  await seekPlayer(media, 12);
  await expect(editor.locator('.alignment-current p')).toHaveText(lines[0]!.text);
  await seekPlayer(media, 35);
  await expect(editor.locator('.alignment-current p')).toHaveText(lines[2]!.text);
  await expect.poll(() => media.evaluate((audio) => !audio.paused)).toBe(true);
  await expect.poll(() => media.evaluate((audio) => audio.currentTime)).toBeGreaterThan(35);

  await editor.getByRole('button', { name: '试听当前句', exact: true }).click();
  await expect.poll(() => media.evaluate((audio) => !audio.paused)).toBe(true);
  await seekPlayer(media, 42);
  await expect.poll(() => media.evaluate((audio) => audio.paused)).toBe(true);
  await expect(editor.locator('.alignment-current p')).toHaveText(lines[2]!.text);

  await editor.getByRole('button', { name: '下一句', exact: true }).click();
  await expect.poll(() => media.evaluate((audio) => audio.paused)).toBe(true);
  await expect
    .poll(() => media.evaluate((audio) => audio.currentTime))
    .toBeGreaterThanOrEqual(64.99);
  await expect.poll(() => media.evaluate((audio) => audio.currentTime)).toBeLessThan(65.1);
  await expect(editor.locator('.alignment-current p')).toHaveText(lines[3]!.text);
  expect(await page.evaluate(() => window.__editorAudioElements.length)).toBe(1);
  expect(await media.evaluate((audio) => audio.isConnected)).toBe(true);
});

test('native fallback follows seeks without selecting metadata or unknown-time sentences', async ({
  page,
}) => {
  // Without server peaks the editor decodes the file; failing both forces the native fallback.
  await page.route('**/api/v1/media/*/waveform', (route) => route.fulfill({ status: 503 }));
  await page.addInitScript(() => {
    AudioContext.prototype.decodeAudioData = () =>
      Promise.reject(new DOMException('Synthetic decoder failure', 'EncodingError'));
  });
  const materialId = await importTimedMaterial(page, '原生回退跟随当前句', 75);
  await page.goto('/materials/' + materialId + '/edit?step=transcript');

  const editor = page.locator('.audio-alignment-editor');
  const audio = editor.locator('audio.segment-audio-native');
  await expect(editor.getByRole('group', { name: '音频控制', exact: true })).toBeVisible({
    timeout: 20000,
  });
  const player = (await audio.elementHandle()) as ElementHandle<HTMLAudioElement>;
  await expect(editor.locator('.alignment-current p')).toHaveText(lines[0]!.text);

  await seekPlayer(player, 1.5);
  await expect(editor.locator('.alignment-current p')).toHaveText(lines[0]!.text);
  await seekPlayer(player, 12);
  await expect(editor.locator('.alignment-current p')).toHaveText(lines[0]!.text);
  await seekPlayer(player, 35);
  await expect(editor.locator('.alignment-current p')).toHaveText(lines[2]!.text);

  await page
    .getByRole('region', { name: '文稿句子表', exact: true })
    .getByRole('option', { name: '选择第 1 句', exact: true })
    .click();
  await expect.poll(() => player.evaluate((element) => element.paused)).toBe(true);
  await expect
    .poll(() => player.evaluate((element) => element.currentTime))
    .toBeGreaterThanOrEqual(2.99);
  await expect.poll(() => player.evaluate((element) => element.currentTime)).toBeLessThan(3.1);
  await expect(editor.locator('.alignment-current p')).toHaveText(lines[0]!.text);
  expect(await audio.count()).toBe(1);
  expect(await player.evaluate((element) => element.isConnected)).toBe(true);
});

test('short recordings default to the full local timeline', async ({ page }) => {
  const shortLine = { text: 'The short recording is ready.', startMs: 1000, endMs: 18000 };
  const materialId = await importTimedMaterial(page, '短音频时间轴', 20, [shortLine]);
  await page.goto('/materials/' + materialId + '/edit?step=transcript');
  const editor = page.locator('.audio-alignment-editor');
  const waveform = editor.getByRole('group', { name: '音频波形与字幕时间轴' });
  await expect(editor.getByRole('button', { name: '播放音频', exact: true })).toBeEnabled({
    timeout: 20000,
  });
  await expect(editor.getByRole('button', { name: '全长' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(waveform).toHaveAttribute('data-window-seconds', '20');
  await expect.poll(async () => visibleWindowScale(page)).toBeGreaterThan(0.99);
  // WaveSurfer rounds bar widths to whole pixels, up to one bar beyond a narrow viewport.
  expect(await visibleWindowScale(page)).toBeLessThan(1.03);
});

test('draws server peaks and streams the recording instead of decoding the whole file', async ({
  page,
}) => {
  const materialId = await importTimedMaterial(page, '流式波形', 75);
  const wholeFileRequests: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (/^\/api\/v1\/media\/[^/]+$/.test(path) && !request.headers().range)
      wholeFileRequests.push(path);
  });
  const waveformResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith('/waveform'),
  );
  await page.goto('/materials/' + materialId + '/edit?step=transcript');
  const waveform = (await (await waveformResponse).json()).data as {
    peaksPerSecond: number;
    durationMs: number;
    peaks: number[];
  };
  expect(waveform.peaksPerSecond).toBe(100);
  expect(Math.abs(waveform.durationMs - 75000)).toBeLessThan(100);
  expect(Math.max(...waveform.peaks)).toBe(255);
  const editor = page.locator('.audio-alignment-editor');
  await expect(editor.getByRole('button', { name: '播放音频', exact: true })).toBeEnabled({
    timeout: 20000,
  });
  await expect(editor.getByRole('group', { name: '音频波形与字幕时间轴' })).toHaveAttribute(
    'data-window-seconds',
    '30',
  );
  expect(wholeFileRequests).toEqual([]);
});
