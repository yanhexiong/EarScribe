import { expect, test, type Page } from '@playwright/test';
import { chooseStudioOption } from './studio-controls';

function wav(seconds = 4) {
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

async function dragSlider(page: Page, fraction: number) {
  const slider = page.getByRole('slider', { name: '音频进度' });
  const box = await slider.boundingBox();
  if (!box) throw new Error('音频进度滑杆没有布局位置');
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.08, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * fraction, y, { steps: 5 });
  await page.mouse.up();
}

test('seek the real audio clock and play only aligned sentences', async ({ page }, testInfo) => {
  const transcript = 'We heard birds. Then they flew home. Before sunset.';
  const srt = `1\n00:00:00,000 --> 00:00:04,000\n${transcript}\n`;
  const importResponse = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: 'Review cue playback',
      format: 'srt',
      text: srt,
      audio: { name: 'review.wav', mimeType: 'audio/wav', buffer: wav() },
    },
  });
  expect(importResponse.ok()).toBeTruthy();
  const imported = (await importResponse.json()).data;
  const material = (
    await (await page.request.get('/api/v1/materials/' + imported.materialId)).json()
  ).data;
  expect(material.mediaId ?? material.material.mediaId).toBeTruthy();
  const revisionResponse = await page.request.post(
    '/api/v1/revisions/' + imported.revisionId + '/publish',
    { data: { expectedVersion: material.revision.version } },
  );
  expect(revisionResponse.ok()).toBeTruthy();
  const segment = material.segments[0];
  const targetStart = transcript.indexOf('birds');
  const exerciseResponse = await page.request.post('/api/v1/exercises', {
    data: {
      materialId: imported.materialId,
      materialRevisionId: imported.revisionId,
      title: 'Review cue playback',
      segmentIds: [segment.id],
      blanks: [
        { segmentId: segment.id, startOffset: targetStart, endOffset: targetStart + 5 },
        {
          segmentId: segment.id,
          startOffset: transcript.indexOf('home'),
          endOffset: transcript.indexOf('home') + 4,
        },
      ],
    },
  });
  expect(exerciseResponse.ok()).toBeTruthy();
  const exercise = (await exerciseResponse.json()).data;
  const publishResponse = await page.request.post(
    '/api/v1/exercises/' + exercise.exerciseVersion.id + '/publish',
    { data: { expectedVersion: exercise.exerciseVersion.version } },
  );
  expect(publishResponse.ok()).toBeTruthy();
  const sessionResponse = await page.request.post('/api/v1/sessions', {
    data: { exerciseVersionId: exercise.exerciseVersion.id },
  });
  expect(sessionResponse.ok()).toBeTruthy();
  const session = (await sessionResponse.json()).data;
  const attemptResponse = await page.request.post(
    '/api/v1/sessions/' + session.session.id + '/attempts',
    {
      data: {
        segmentId: segment.id,
        submissionId: 'review-cue-playback-submit',
        answersByBlank: {
          [exercise.blanks[0].id]: 'bird',
          [exercise.blanks[1].id]: 'house',
        },
      },
    },
  );
  expect(attemptResponse.ok()).toBeTruthy();
  const ownDue = (
    await (await page.request.get('/api/v1/reviews/due?limit=100')).json()
  ).data.filter((item: { materialTitle: string }) => item.materialTitle === 'Review cue playback');
  expect(ownDue).toHaveLength(2);
  const ownCardIds = ownDue
    .sort((left: { targetBlank: { id: string } }, right: { targetBlank: { id: string } }) =>
      left.targetBlank.id === exercise.blanks[0].id
        ? -1
        : right.targetBlank.id === exercise.blanks[0].id
          ? 1
          : 0,
    )
    .map((item: { card: { id: string } }) => item.card.id);

  await page.route('**/api/v1/reviews/due**', async (route) => {
    const response = await route.fetch();
    const envelope = (await response.json()) as {
      data: Array<{
        materialTitle: string;
        targetBlank: { id: string };
        [key: string]: unknown;
      }>;
    };
    return route.fulfill({
      response,
      json: {
        ...envelope,
        data: envelope.data
          .filter((item) => item.materialTitle === 'Review cue playback')
          .sort((left, right) =>
            left.targetBlank.id === exercise.blanks[0].id
              ? -1
              : right.targetBlank.id === exercise.blanks[0].id
                ? 1
                : 0,
          )
          .map((item) => {
            if (item.materialTitle !== 'Review cue playback') return item;
            const marker = '{{blank:' + item.targetBlank.id + '}}';
            const birdsBlank = item.targetBlank.id === exercise.blanks[0].id;
            return {
              ...item,
              materialId: imported.materialId,
              cues: [
                {
                  id: 'e2e:cue:1',
                  clozeText: 'We heard ' + (birdsBlank ? marker : 'birds') + '.',
                  timeStartMs: 400,
                  timeEndMs: 1200,
                  hiddenWordCount: 1,
                  timing: 'aligned',
                },
                {
                  id: 'e2e:cue:2',
                  clozeText: 'Then they flew ' + (birdsBlank ? 'home' : marker) + '.',
                  timeStartMs: 1400,
                  timeEndMs: 2300,
                  hiddenWordCount: 0,
                  timing: 'aligned',
                },
                {
                  id: 'e2e:cue:3',
                  clozeText: 'Before ' + marker + ' sunset.',
                  timeStartMs: null,
                  timeEndMs: null,
                  hiddenWordCount: 0,
                  timing: 'unavailable',
                },
                {
                  id: 'e2e:cue:4',
                  clozeText: 'The wind grew quiet.',
                  timeStartMs: 2600,
                  timeEndMs: 3500,
                  hiddenWordCount: 0,
                  timing: 'aligned',
                },
              ],
            };
          }),
      },
    });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/reviews?cards=' + encodeURIComponent(ownCardIds.join(',')));
  await expect(page.locator('#review-answer')).not.toBeFocused();
  const stickyPlayer = page.locator('.review-audio-player');
  await expect(stickyPlayer).toHaveCSS('position', 'sticky');
  await expect(page.locator('.review-cue')).toHaveCount(4);
  await page.evaluate(() => window.scrollTo(0, 600));
  await expect
    .poll(() =>
      stickyPlayer.evaluate((node) => {
        const style = getComputedStyle(node);
        return Math.abs(node.getBoundingClientRect().top - Number.parseFloat(style.top)) < 2;
      }),
    )
    .toBe(true);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  await page.screenshot({ path: testInfo.outputPath('review-mobile.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const audio = page.locator('audio');
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).readyState))
    .toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: '当前句子' })).toBeEnabled();
  await expect(page.getByRole('button', { name: '第 3 句尚未完成时间对齐' })).toBeDisabled();
  const unalignedTarget = page
    .locator('.review-cue--target')
    .filter({ has: page.getByRole('button', { name: '第 3 句尚未完成时间对齐' }) });
  await expect(unalignedTarget).toContainText('目标句');
  await expect(unalignedTarget).toHaveAttribute('aria-current', 'true');
  await expect(unalignedTarget).toHaveCSS('border-top-style', 'solid');
  await expect(page.getByRole('link', { name: '在材料编辑器中对齐音频文字' })).toHaveAttribute(
    'href',
    '/materials/' + imported.materialId + '/edit',
  );
  await expect(page.locator('.review-workbench')).not.toContainText('birds');

  await dragSlider(page, 0.5);
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentTime))
    .toBeGreaterThan(1.7);
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentTime))
    .toBeLessThan(2.3);

  await page.keyboard.press('Alt+P');
  await expect
    .poll(() => audio.evaluate((element) => !(element as HTMLAudioElement).paused))
    .toBe(true);
  await page.keyboard.press('Alt+P');
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).paused))
    .toBe(true);
  await page.keyboard.press('Alt+R');
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentTime))
    .toBeLessThan(0.2);

  const firstCue = page.getByRole('button', { name: '播放第 1 句', exact: true });
  await firstCue.click();
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentTime))
    .toBeGreaterThanOrEqual(0.4);
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).paused))
    .toBe(true);
  const stoppedAt = await audio.evaluate((element) => (element as HTMLAudioElement).currentTime);
  expect(stoppedAt).toBeCloseTo(1.2, 1);

  await firstCue.click();
  await expect
    .poll(() => audio.evaluate((element) => !(element as HTMLAudioElement).paused))
    .toBe(true);
  await dragSlider(page, 0.68);
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentTime))
    .toBeGreaterThan(2.2);
  await expect
    .poll(() => audio.evaluate((element) => !(element as HTMLAudioElement).paused))
    .toBe(true);
  await page.getByRole('button', { name: '暂停原句' }).click();
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).paused))
    .toBe(true);

  await page.getByRole('button', { name: '完整录音' }).click();
  await expect(page.getByRole('slider', { name: '音频进度' })).toHaveAttribute('min', '0');
  await firstCue.click();
  await expect
    .poll(() => audio.evaluate((element) => !(element as HTMLAudioElement).paused))
    .toBe(true);
  await dragSlider(page, 0.68);
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentTime))
    .toBeGreaterThan(2.2);
  await expect
    .poll(() => audio.evaluate((element) => !(element as HTMLAudioElement).paused))
    .toBe(true);
  await page.getByRole('button', { name: '暂停原句' }).click();
  await page.getByRole('button', { name: '当前句子' }).click();
  await chooseStudioOption(page.getByLabel('播放速度'), '0.7');
  await firstCue.click();
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).playbackRate))
    .toBe(0.7);
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).paused))
    .toBe(true);

  await page.getByLabel('输入听到的词或短语').fill('birds');
  await page.getByRole('button', { name: '提交答案', exact: true }).click();
  await expect(page.locator('.review-result')).toContainText('原句答案：birds');
  const firstMediaUrl = await audio.evaluate((element) => (element as HTMLAudioElement).currentSrc);
  await page.keyboard.press('3');
  await expect(page.locator('.queue-counter')).toHaveText('2/2');
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).readyState))
    .toBeGreaterThan(0);
  await expect(page.getByRole('slider', { name: '音频进度' })).toBeEnabled();
  await expect(page.getByRole('slider', { name: '音频进度' })).toHaveAttribute('max', '4000');
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentSrc))
    .toBe(firstMediaUrl);
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).duration))
    .toBeCloseTo(4, 0);
});
