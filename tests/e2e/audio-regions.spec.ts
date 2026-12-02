import { expect, test } from '@playwright/test';
import { chooseStudioOption } from './studio-controls';

function wav(seconds = 5) {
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
  for (let index = 0; index < sampleCount; index += 1)
    bytes.writeInt16LE(
      Math.round(Math.sin((index / sampleRate) * 440 * 2 * Math.PI) * 1200),
      44 + index * 2,
    );
  return bytes;
}

test('save narration playback policy, skip it in unit playback, and replay the untouched original', async ({
  page,
}) => {
  const transcript = 'We heard birds, then they flew home before sunset.';
  const importedResponse = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: 'Audio region playback',
      format: 'srt',
      text: `1\n00:00:00,000 --> 00:00:05,000\n${transcript}\n`,
      audio: { name: 'audio-regions.wav', mimeType: 'audio/wav', buffer: wav() },
    },
  });
  expect(importedResponse.ok()).toBeTruthy();
  const imported = (await importedResponse.json()).data as {
    materialId: string;
    revisionId: string;
  };
  const detailResponse = await page.request.get('/api/v1/materials/' + imported.materialId);
  expect(detailResponse.ok()).toBeTruthy();
  const detail = (await detailResponse.json()).data as {
    material: { mediaId: string; durationMs: number };
    revision: { version: number };
    segments: Array<{ id: string; text: string }>;
  };
  expect(detail.material.mediaId).toBeTruthy();

  await page.goto('/materials/' + imported.materialId + '?step=overview');
  await expect(
    page
      .getByRole('navigation', { name: '材料制作步骤' })
      .getByRole('button', { name: /文稿准备与校对/ }),
  ).toHaveAttribute('aria-current', 'step');
  const editor = page.locator('.audio-region-editor').filter({ hasText: '长静音与旁白' });
  await page.getByRole('button', { name: '处理设置', exact: true }).click();
  await editor.locator('summary').click();
  await editor.getByRole('button', { name: '添加旁白／自定义区间' }).click();
  await editor.getByLabel('区间 1 起点').fill('1');
  await editor.getByLabel('区间 1 终点').fill('2');
  await chooseStudioOption(editor.getByLabel('区间 1 类型'), 'narration');
  await chooseStudioOption(editor.getByLabel('区间 1 播放方式'), 'skip');
  await editor.getByRole('button', { name: '保存播放区间' }).click();
  await expect(editor.getByRole('status')).toContainText('完整原音频可随时回听');
  const savedResponse = await page.request.get(`/api/v1/media/${detail.material.mediaId}/regions`);
  expect(savedResponse.ok()).toBeTruthy();
  expect((await savedResponse.json()).data.regions[0]).toMatchObject({
    startMs: 1000,
    endMs: 2000,
    kind: 'narration',
    action: 'skip',
  });

  await page.reload();
  const reloadedEditor = page.locator('.audio-region-editor').filter({ hasText: '长静音与旁白' });
  await page.getByRole('button', { name: '处理设置', exact: true }).click();
  await reloadedEditor.locator('summary').click();
  await expect(reloadedEditor.getByLabel('区间 1 起点')).toHaveValue('1');
  await expect(reloadedEditor.getByLabel('区间 1 类型')).toHaveAttribute('value', 'narration');
  await expect(reloadedEditor.getByLabel('区间 1 播放方式')).toHaveAttribute('value', 'skip');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    .toBe(true);
  await page.screenshot({
    path: '/tmp/listening-audio-regions-mobile.png',
    fullPage: true,
    animations: 'disabled',
  });
  await page.setViewportSize({ width: 1440, height: 1000 });

  const publish = await page.request.post('/api/v1/revisions/' + imported.revisionId + '/publish', {
    data: { expectedVersion: detail.revision.version },
  });
  expect(publish.ok()).toBeTruthy();
  const segment = detail.segments[0]!;
  const blankOffset = transcript.indexOf('birds');
  const exerciseResponse = await page.request.post('/api/v1/exercises', {
    data: {
      materialId: imported.materialId,
      materialRevisionId: imported.revisionId,
      title: 'Audio region playback',
      segmentIds: [segment.id],
      blanks: [{ segmentId: segment.id, startOffset: blankOffset, endOffset: blankOffset + 5 }],
    },
  });
  expect(exerciseResponse.ok()).toBeTruthy();
  const exercise = (await exerciseResponse.json()).data;
  const published = await page.request.post(
    '/api/v1/exercises/' + exercise.exerciseVersion.id + '/publish',
    { data: { expectedVersion: exercise.exerciseVersion.version } },
  );
  expect(published.ok()).toBeTruthy();
  const sessionResponse = await page.request.post('/api/v1/sessions', {
    data: { exerciseVersionId: exercise.exerciseVersion.id },
  });
  expect(sessionResponse.ok()).toBeTruthy();
  const session = (await sessionResponse.json()).data;

  await page.goto('/sessions/' + session.session.id);
  const audio = page.getByLabel('音频播放器');
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).readyState))
    .toBeGreaterThan(0);
  const autoSkip = page.getByRole('checkbox', { name: '自动跳过已标记的静音／旁白' });
  await expect(autoSkip).toBeChecked();

  await page.getByRole('button', { name: '连续播放本单元' }).click();
  await expect
    .poll(() => audio.evaluate((element) => !(element as HTMLAudioElement).paused))
    .toBe(true);
  await audio.evaluate((element) => {
    const player = element as HTMLAudioElement;
    player.playbackRate = 0.25;
    player.currentTime = 1.2;
  });
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentTime), {
      timeout: 3000,
    })
    .toBeGreaterThanOrEqual(1.95);
  await audio.evaluate((element) => (element as HTMLAudioElement).pause());

  await autoSkip.uncheck();
  await page.getByRole('button', { name: '连续播放本单元' }).click();
  await audio.evaluate((element) => {
    const player = element as HTMLAudioElement;
    player.playbackRate = 0.25;
    player.currentTime = 1.2;
  });
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentTime))
    .toBeGreaterThan(1.2);
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentTime))
    .toBeLessThan(1.95);
  await audio.evaluate((element) => (element as HTMLAudioElement).pause());

  await autoSkip.check();
  await page.getByRole('button', { name: '播放完整原音频' }).click();
  await expect(page.getByText('完整原音频模式保留所有静音和旁白。')).toBeVisible();
  await audio.evaluate((element) => {
    const player = element as HTMLAudioElement;
    player.playbackRate = 0.25;
    player.currentTime = 1.2;
  });
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentTime))
    .toBeGreaterThan(1.2);
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentTime))
    .toBeLessThan(1.95);
});
