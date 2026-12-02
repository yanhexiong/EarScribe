import { expect, test } from '@playwright/test';
import { formatReviewTime } from '../../apps/web/src/features/transcript-workspace/review-logic';
import { importReadyMaterial } from '../fixtures/ready-material';
import { routeFeatureReadiness } from './model-settings-fixtures';

const transcript = [
  'The curious children packed their bags and stepped outside.',
  'They crossed the garden and watched several bright butterflies.',
  'Their friendly neighbor waved and offered lemonade.',
];

async function openGeneratedPreview(page: import('@playwright/test').Page, title: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const material = await importReadyMaterial(page, title, transcript.join('\n\n'));
  await routeFeatureReadiness(page, { cloze: true });

  const detail = (await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json())
    .data;
  const segments = [...detail.segments].sort(
    (left: { ordinal: number }, right: { ordinal: number }) => left.ordinal - right.ordinal,
  );
  expect(segments).toHaveLength(3);
  expect(detail.material.mediaId).toBeTruthy();

  await page.goto(
    `/materials/${material.materialId}/edit?step=cloze&revision=${material.revisionId}&clozeTab=automatic`,
  );
  const generate = page.getByRole('button', { name: '生成挖空预览', exact: true });
  await expect(generate).toBeVisible();
  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/materials/${material.materialId}/generate`) &&
      response.request().method() === 'POST',
  );
  await generate.click();
  const response = await responsePromise;
  expect(response.ok()).toBeTruthy();
  const taskId = ((await response.json()).data as { jobId: string }).jobId;
  await expect
    .poll(async () => {
      const task = (await (await page.request.get(`/api/v1/jobs/${taskId}`)).json()).data;
      return ['needs_review', 'succeeded'].includes(task.status);
    })
    .toBe(true);
  const task = (await (await page.request.get(`/api/v1/jobs/${taskId}`)).json()).data;
  const exerciseId = task.output?.exerciseVersionId as string;
  expect(exerciseId).toBeTruthy();
  await expect(page).toHaveURL(new RegExp(`exercise=${exerciseId}`));
  await expect(page).toHaveURL(/clozeView=preview/);
  const preview = page.getByRole('region', { name: '挖空预览' });
  await expect(preview).toBeVisible();
  const exercise = (await (await page.request.get(`/api/v1/exercises/${exerciseId}`)).json()).data;
  expect(exercise.blanks.length).toBeGreaterThan(0);
  return { material, detail, segments, exercise, exerciseId, preview };
}

function sentenceRangeLabel(startMs: number, endMs: number): string {
  return `${formatReviewTime(startMs)}–${formatReviewTime(endMs)}`;
}

async function clipButtonVisual(button: import('@playwright/test').Locator) {
  return button.evaluate((element) => {
    const rgb = (value: string) => {
      const channels = value.match(/[\d.]+/gu)?.map(Number);
      if (!channels || channels.length < 3) throw new Error(`Unexpected color: ${value}`);
      return channels.slice(0, 3).map((channel) => {
        const normalized = channel / 255;
        return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
      });
    };
    const luminance = (channels: number[]) =>
      0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
    const style = getComputedStyle(element);
    const foreground = luminance(rgb(style.color));
    const background = luminance(rgb(style.backgroundColor));
    return {
      contrastRatio:
        (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05),
      disabled: (element as HTMLButtonElement).disabled,
      opacity: style.opacity,
      color: style.color,
      backgroundColor: style.backgroundColor,
      transitionDuration: style.transitionDuration,
    };
  });
}

async function settledButtonVisual(button: import('@playwright/test').Locator) {
  await expect(button).toBeEnabled();
  await expect
    .poll(() =>
      button.evaluate((element) =>
        element
          .getAnimations()
          .every((item) => item.playState === 'finished' || item.playState === 'idle'),
      ),
    )
    .toBe(true);
  return clipButtonVisual(button);
}

test('preview sentence buttons show the exact practice ranges and the media supports byte seeking', async ({
  page,
}) => {
  const { material, segments, preview } = await openGeneratedPreview(page, '挖空逐句试听范围');
  const detail = (await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json())
    .data;
  const range = await page.request.get(`/api/v1/media/${detail.material.mediaId}`, {
    headers: { Range: 'bytes=8000-9000' },
  });
  expect(range.status()).toBe(206);
  const headers = range.headers();
  expect(headers['accept-ranges']).toBe('bytes');
  expect(headers['content-range']).toMatch(/^bytes 8000-9000\/\d+$/u);
  expect((await range.body()).byteLength).toBe(1001);

  const rows = preview.getByTestId('cloze-preview-sentence');
  await expect(rows).toHaveCount(3);
  for (const [index, segment] of segments.entries()) {
    const row = rows.nth(index);
    await expect(
      row.getByRole('button', { name: `播放原文第 ${index + 1} 句的音频` }),
    ).toBeVisible();
    await expect(row.locator('.cloze-generation-preview__sentence-info')).toHaveCount(1);
    await expect(row.locator('.sentence-clip-button')).toHaveClass(/button--outline/u);
    await expect(row.locator('.sentence-clip-button__range')).toHaveCSS('font-weight', '400');
    await expect(row.locator('.sentence-clip-button__range')).toHaveText(
      sentenceRangeLabel(segment.timeStartMs, segment.timeEndMs),
    );
  }
});

test('a sentence clip ends at its own boundary while answers can be revealed for a screenshot', async ({
  page,
}, testInfo) => {
  const { segments, exercise, preview } = await openGeneratedPreview(page, '试听并核对挖空答案');
  const answerToggle = preview.getByRole('button', { name: '显示答案', exact: true });
  await expect(answerToggle).toHaveAttribute('aria-pressed', 'false');
  await answerToggle.click();
  const hideAnswers = preview.getByRole('button', { name: '隐藏答案', exact: true });
  await expect(hideAnswers).toHaveAttribute('aria-pressed', 'true');
  const answerCounts = new Map<string, number>();
  for (const blank of exercise.blanks)
    answerCounts.set(blank.answer, (answerCounts.get(blank.answer) ?? 0) + 1);
  for (const [answer, count] of answerCounts)
    await expect(preview.getByRole('img', { name: `挖空：${answer}` })).toHaveCount(count);

  const singleWordFragments = await preview
    .locator('.cloze-preview__answer')
    .evaluateAll((nodes) =>
      nodes
        .filter((node) => !/\s/u.test(node.textContent ?? ''))
        .map((node) => node.getClientRects().length),
    );
  expect(singleWordFragments.length).toBeGreaterThan(0);
  expect(singleWordFragments.every((count) => count === 1)).toBe(true);

  const clip = segments[1]!;
  const sentence = preview.getByTestId('cloze-preview-sentence').nth(1);
  const play = sentence.getByRole('button', { name: '播放原文第 2 句的音频' });
  await play.click();
  await expect(sentence.getByRole('button', { name: '停止原文第 2 句的音频' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const activeButton = sentence.getByRole('button', { name: '停止原文第 2 句的音频' });
  const immediateVisual = await clipButtonVisual(activeButton);
  const settledVisual = await settledButtonVisual(activeButton);
  console.info(
    `[round46b] clip button visual ${JSON.stringify({ immediate: immediateVisual, settled: settledVisual })}`,
  );
  expect(settledVisual.contrastRatio).toBeGreaterThanOrEqual(4.5);
  const audio = preview.getByTestId('cloze-clip-audio');
  await expect
    .poll(() => audio.evaluate((element: HTMLAudioElement) => element.paused))
    .toBe(false);
  await page.screenshot({
    path: testInfo.outputPath('preview.jpg'),
    type: 'jpeg',
    quality: 70,
    fullPage: false,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      page
        .locator('.sidebar')
        .evaluate((element) =>
          element
            .getAnimations()
            .every((item) => item.playState === 'finished' || item.playState === 'idle'),
        ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    )
    .toBe(true);
  await page.screenshot({
    path: testInfo.outputPath('preview-390.jpg'),
    type: 'jpeg',
    quality: 70,
    fullPage: false,
  });

  const audioEndSeconds = clip.timeEndMs / 1000;
  await expect(sentence.getByRole('button', { name: '播放原文第 2 句的音频' })).toBeVisible({
    timeout: 6000,
  });
  await expect.poll(() => audio.evaluate((element: HTMLAudioElement) => element.paused)).toBe(true);
  const stoppedAtSeconds = await audio.evaluate((element: HTMLAudioElement) => element.currentTime);
  expect(stoppedAtSeconds).toBeGreaterThanOrEqual(audioEndSeconds);
  expect(stoppedAtSeconds).toBeLessThanOrEqual(audioEndSeconds + 0.15);
  await hideAnswers.click();
  await expect(preview.getByRole('button', { name: '显示答案', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect(preview.getByRole('img', { name: /^挖空：/u })).toHaveCount(0);
});

test('starting another sentence replaces the playing clip', async ({ page }) => {
  const { preview } = await openGeneratedPreview(page, '切换逐句音频');
  const first = preview.getByTestId('cloze-preview-sentence').nth(0);
  const third = preview.getByTestId('cloze-preview-sentence').nth(2);
  await first.getByRole('button', { name: '播放原文第 1 句的音频' }).click();
  await expect(first.getByRole('button', { name: '停止原文第 1 句的音频' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await third.getByRole('button', { name: '播放原文第 3 句的音频' }).click();
  await expect(third.getByRole('button', { name: '停止原文第 3 句的音频' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(first.getByRole('button', { name: '播放原文第 1 句的音频' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
});

async function openManualEditor(page: import('@playwright/test').Page, title: string) {
  const prepared = await openGeneratedPreview(page, title);
  const firstPreviewSentence = prepared.preview.getByTestId('cloze-preview-sentence').first();
  await firstPreviewSentence.getByRole('button', { name: '调整原文第 1 句的挖空' }).click();
  await expect(page).toHaveURL(/clozeTab=manual/);
  await expect(page).toHaveURL(/clozeView=edit/);
  const box = page.locator('.cloze-preview');
  await expect(box).toBeVisible();
  return { ...prepared, box };
}

test('full audio in the left panel stops the sentence clip in the manual editor', async ({
  page,
}) => {
  const { box } = await openManualEditor(page, '手动挖空时切换音频');
  const playSentence = box.getByRole('button', { name: '播放原文第 1 句的音频' });
  await playSentence.click();
  await expect(box.getByRole('button', { name: '停止原文第 1 句的音频' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const previewAudio = box.getByTestId('cloze-clip-audio');
  await expect
    .poll(() => previewAudio.evaluate((element: HTMLAudioElement) => element.paused))
    .toBe(false);
  const source = page.getByRole('region', { name: '已校对文稿' });
  await source.getByRole('button', { name: '播放完整音频', exact: true }).click();
  await expect(box.getByRole('button', { name: '播放原文第 1 句的音频' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect
    .poll(() => previewAudio.evaluate((element: HTMLAudioElement) => element.paused))
    .toBe(true);
});

test('manual preview follows the next sentence when Alt plus Arrow Down moves selection', async ({
  page,
}) => {
  const { box, segments } = await openManualEditor(page, '逐句挖空试听与键盘导航');
  const navigation = page.getByRole('group', { name: '逐句编辑导航' });
  await expect(navigation).toContainText('第 1 / 3 句');
  await box.getByRole('button', { name: '播放原文第 1 句的音频' }).click();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(navigation).toContainText('第 2 / 3 句');
  const second = segments[1]!;
  await expect(box.getByRole('button', { name: '播放原文第 2 句的音频' })).toBeVisible();
  await expect(box.locator('.sentence-clip-button__range')).toHaveText(
    sentenceRangeLabel(second.timeStartMs, second.timeEndMs),
  );
});

test('an untimed sentence in the public API cannot bypass the stage-one cloze gate', async ({
  page,
}) => {
  const material = await importReadyMaterial(
    page,
    '未校准时间仍留在第一阶段',
    transcript.join('\n\n'),
  );
  const source = (await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json())
    .data;
  const initialSegments = [...source.segments]
    .sort((left: { ordinal: number }, right: { ordinal: number }) => left.ordinal - right.ordinal)
    .map(
      (segment: {
        text: string;
        textStartOffset: number;
        textEndOffset: number;
        timeStartMs: number;
        timeEndMs: number;
        alignmentStatus: string;
      }) => ({
        text: segment.text,
        textStartOffset: segment.textStartOffset,
        textEndOffset: segment.textEndOffset,
        timeStartMs: segment.timeStartMs,
        timeEndMs: segment.timeEndMs,
        alignmentStatus: segment.alignmentStatus,
      }),
    );
  const created = await page.request.post(`/api/v1/materials/${material.materialId}/revisions`, {
    data: {
      correctedText: source.revision.correctedText,
      transcriptKind: 'edited',
      status: 'needs_review',
      segments: initialSegments,
    },
  });
  expect(created.ok()).toBeTruthy();
  const createdRevision = (await created.json()).data;
  const detail = (
    await (
      await page.request.get(
        `/api/v1/materials/${material.materialId}?revision=${createdRevision.id}`,
      )
    ).json()
  ).data;
  const update = await page.request.patch(`/api/v1/revisions/${createdRevision.id}`, {
    data: {
      expectedVersion: createdRevision.version,
      correctedText: detail.revision.correctedText,
      status: 'needs_review',
      segments: detail.segments.map((segment: (typeof detail.segments)[number], index: number) => ({
        id: segment.id,
        text: segment.text,
        textStartOffset: segment.textStartOffset,
        textEndOffset: segment.textEndOffset,
        timeStartMs: index === 1 ? null : segment.timeStartMs,
        timeEndMs: index === 1 ? null : segment.timeEndMs,
        timingCleared: index === 1,
        alignmentStatus: segment.alignmentStatus,
      })),
    },
  });
  expect(update.ok()).toBeTruthy();
  const updatedRevision = (await update.json()).data;
  const cleared = (
    await (
      await page.request.get(
        `/api/v1/materials/${material.materialId}?revision=${createdRevision.id}`,
      )
    ).json()
  ).data;
  expect(cleared.segments).toHaveLength(3);
  expect(cleared.segments[1]).toMatchObject({
    timeStartMs: null,
    timeEndMs: null,
    timingCleared: true,
  });
  const publish = await page.request.post(`/api/v1/revisions/${createdRevision.id}/publish`, {
    data: { expectedVersion: updatedRevision.version },
  });
  expect(publish.status()).toBe(400);
  await page.goto(
    `/materials/${material.materialId}/edit?step=cloze&revision=${createdRevision.id}&clozeTab=automatic`,
  );
  await expect(page).toHaveURL(/step=transcript/);
  await expect(page.getByRole('region', { name: '文稿校对工作区' })).toBeVisible();
  await expect(page.getByRole('region', { name: '挖空预览' })).toHaveCount(0);
});
