import { test, expect, type ElementHandle, type Locator, type Page } from '@playwright/test';
import { acceptStudioConfirmation, chooseStudioOption } from './studio-controls';
import { parseTimecode } from '../../apps/web/src/lib/timecode';
import { reviewWorkspace } from './review-actions';

declare global {
  interface Window {
    __alignmentAudioElements: HTMLAudioElement[];
  }
}

function wav(seconds = 4) {
  const rate = 8000,
    count = rate * seconds,
    b = Buffer.alloc(44 + count * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(b.length - 8, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i++)
    b.writeInt16LE(Math.round(Math.sin((i / rate) * 440 * 2 * Math.PI) * 1200), 44 + i * 2);
  return b;
}
const text = 'I have two dogs because they are friendly.';
const srt = '1\n00:00:00,000 --> 00:00:04,000\n' + text + '\n';

function sentenceRow(page: Page, index: number) {
  return reviewWorkspace(page).locator('[data-row-id]').nth(index);
}

function currentTimeInput(page: Page, side: 'start' | 'end') {
  return reviewWorkspace(page).getByLabel(side === 'start' ? '本句开始时间' : '本句结束时间', {
    exact: true,
  });
}

async function selectSentence(page: Page, index: number) {
  const row = sentenceRow(page, index);
  await expect(row).toBeVisible();
  await row.click();
  await expect(row).toHaveAttribute('aria-selected', 'true');
}

async function setSentenceTime(page: Page, side: 'start' | 'end', value: string) {
  const input = currentTimeInput(page, side);
  await input.fill(value);
  await input.press('Enter');
}

async function sentenceTimeSeconds(page: Page, side: 'start' | 'end') {
  const value = await currentTimeInput(page, side).inputValue();
  const milliseconds = parseTimecode(value);
  return milliseconds === null ? Number.NaN : milliseconds / 1000;
}

async function completeTranscript(page: Page) {
  await reviewWorkspace(page)
    .getByRole('button', { name: '完成校对，进入挖空', exact: true })
    .click();
  const confirmation = page.getByRole('dialog', { name: '确认完成校对' });
  await confirmation.waitFor({ state: 'visible', timeout: 500 }).catch(() => {});
  if (await confirmation.isVisible())
    await confirmation.getByRole('button', { name: '仍要进入挖空' }).click();
}

async function submitImportAndOpen(page: Page, title: string): Promise<string> {
  await page.getByRole('button', { name: '创建并开始解析', exact: true }).click();
  await expect(page).toHaveURL(/\/jobs\?task=/);
  const task = page.locator('.task-row').filter({ hasText: title });
  await expect(task).toContainText('待校对', { timeout: 30000 });
  await task.getByRole('link', { name: '打开材料', exact: true }).click();
  await expect(page).toHaveURL(/\/materials\/material_/);
  await expect(page.getByRole('navigation', { name: '材料制作步骤' })).toBeVisible();
  await expect(page.getByRole('main').getByText(title, { exact: true })).toBeVisible();
  return new URL(page.url()).pathname.split('/')[2]!;
}

async function observeAudioElements(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, '__alignmentAudioElements', { value: [] });
    const originalCreateElement = Document.prototype.createElement;
    Object.defineProperty(Document.prototype, 'createElement', {
      configurable: true,
      value: function (this: Document, tagName: string, options?: ElementCreationOptions) {
        const element = Reflect.apply(originalCreateElement, this, [
          tagName,
          options,
        ]) as HTMLElement;
        if (tagName.toLowerCase() === 'audio') {
          window.__alignmentAudioElements.push(element as HTMLAudioElement);
        }
        return element;
      },
    });
  });
}

async function trackedAudioCount(page: Page) {
  return page.evaluate(() => window.__alignmentAudioElements.length);
}

async function setCurrentTime(audio: ElementHandle, seconds: number) {
  await audio.evaluate((element, time) => {
    const media = element as HTMLAudioElement;
    media.currentTime = time;
    media.dispatchEvent(new Event('timeupdate'));
  }, seconds);
}

async function clickAtPlaybackTime(button: Locator, audio: ElementHandle, seconds: number) {
  await expect(button).toBeEnabled();
  // Seek and activate in one browser task so the live clock cannot cross a 100 ms mark.
  await button.evaluate(
    (element, { media, time }) => {
      (media as HTMLAudioElement).currentTime = time;
      (element as HTMLButtonElement).click();
    },
    { media: audio, time: seconds },
  );
}

async function materialStep(
  page: import('@playwright/test').Page,
  step: 'transcript' | 'cloze' | 'overview',
) {
  const title = { transcript: '文稿准备与校对', cloze: '制作挖空练习', overview: '总览与微调' }[
    step
  ];
  const button = page
    .getByRole('navigation', { name: '材料制作步骤' })
    .getByRole('button', { name: new RegExp(title) });
  if ((await button.textContent())?.includes('制作挖空练习') && (await button.isDisabled())) {
    await completeTranscript(page);
  } else await button.click();
  await expect(button).toHaveAttribute('aria-current', 'step');
}

async function automaticClozeMethod(page: Page) {
  const tab = page
    .getByRole('tablist', { name: '挖空方式' })
    .getByRole('tab', { name: /自动\s*\/\s*AI 挖空/ });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}

async function waitForGenerationPreview(page: Page, materialId: string, taskId: string) {
  await expect(page).toHaveURL(new RegExp('/materials/' + materialId + '/edit\\?.*step=cloze'));
  await expect
    .poll(async () => {
      const response = await page.request.get('/api/v1/jobs/' + taskId);
      const task = (await response.json()).data;
      return ['needs_review', 'succeeded'].includes(task.status);
    })
    .toBe(true);
  const task = (await (await page.request.get('/api/v1/jobs/' + taskId)).json()).data as {
    output?: { exerciseVersionId?: string };
  };
  const exerciseId = task.output?.exerciseVersionId;
  expect(exerciseId).toBeTruthy();
  await expect(page).toHaveURL(new RegExp('exercise=' + exerciseId));
  await expect(page).toHaveURL(/clozeTab=automatic/);

  const exercise = (await (await page.request.get('/api/v1/exercises/' + exerciseId)).json()).data;
  expect(exercise.blanks.length).toBeGreaterThan(0);
  const preview = page.getByRole('region', { name: '挖空预览' });
  await expect(preview).toBeVisible();
  await expect(preview.getByTestId('cloze-preview-sentence').first()).toBeVisible();
  await expect(preview.locator('.blank-word-slots--preview')).toHaveCount(exercise.blanks.length);
  await expect(page.getByTestId('cloze-blank-count')).toHaveText(exercise.blanks.length + ' 空');
  const hiddenWordCount = exercise.blanks.reduce(
    (total: number, blank: { answer: string }) =>
      total + blank.answer.trim().split(/\s+/u).filter(Boolean).length,
    0,
  );
  await expect(preview.locator('.cloze-generation-preview__heading')).toContainText(
    `已挖空 ${exercise.blanks.length} 处 · 隐藏 ${hiddenWordCount} 个词`,
  );
  return { task, exercise, exerciseId };
}

test('import, manual cloze, no-hint keyboard dictation, history and review', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/materials/import');
  await page.getByLabel('材料标题').fill('公园里的伙伴');
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'test.wav', mimeType: 'audio/wav', buffer: wav() });
  await page.getByLabel('粘贴文字或字幕').fill(srt);
  await submitImportAndOpen(page, '公园里的伙伴');
  await materialStep(page, 'cloze');
  const sentence = page.getByRole('group', { name: '逐词选择挖空' });
  await expect(sentence).toContainText(text);
  for (const word of ['dogs', 'because']) {
    await sentence.getByRole('button', { name: word, exact: true }).click();
    await page.getByRole('button', { name: /所选词分别挖空/ }).click();
  }
  await page.getByRole('button', { name: '保存为练习草稿' }).click();
  await materialStep(page, 'overview');
  await page.getByRole('button', { name: '生成学习材料', exact: true }).click();
  await expect(page.getByRole('button', { name: '开始听写', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '开始听写', exact: true }).click();
  await expect(page).toHaveURL(/\/sessions\//);
  await expect(page.getByLabel('第 1 个空')).toBeVisible();
  await expect(page.locator('.dictation-text')).not.toContainText('dogs');
  await expect(page.locator('.dictation-text')).not.toContainText('because');
  await expect(page.getByRole('button', { name: /提示|查看答案/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '收藏表达' })).toHaveCount(0);
  await page.getByRole('button', { name: '连续播放本单元', exact: true }).click();
  await expect
    .poll(() => page.locator('audio').evaluate((el) => (el as HTMLAudioElement).readyState))
    .toBeGreaterThan(1);
  await page.getByLabel('第 1 个空').fill('dogs');
  await page.getByLabel('第 1 个空').press('Tab');
  await expect(page.getByLabel('第 2 个空')).toBeFocused();
  await page.getByLabel('第 2 个空').fill('becuase');
  await expect(page.getByText('草稿已自动保存', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('第 1 个空')).toHaveValue('dogs');
  await expect(page.getByLabel('第 2 个空')).toHaveValue('becuase');
  await page.getByLabel('第 2 个空').press('Enter');
  await expect(page.getByText('本句错 1 空', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '提交本单元并订正', exact: true }).click();
  await expect(page.getByText('本句错 1 空', { exact: true })).toBeVisible();
  await expect(page.locator('.dictation-text')).toContainText('because');
  const correctOutcome = page.locator('.learning-outcome-row').filter({ hasText: 'dogs' });
  await expect(correctOutcome.getByRole('button', { name: '收藏表达' })).toBeVisible();
  await correctOutcome.getByRole('button', { name: '收藏表达' }).click();
  await expect(correctOutcome.getByRole('button', { name: '已收藏' })).toBeVisible();
  await page.getByRole('button', { name: '完成本轮', exact: true }).click();
  await page.getByRole('link', { name: '查看错词归纳' }).click();
  await expect(page.getByRole('heading', { name: /错词/ }).first()).toBeVisible();
  await expect(page.getByText('becuase', { exact: true }).first()).toBeVisible();
  const wrongObservation = page.locator('.observation-card').filter({ hasText: 'becuase' });
  await wrongObservation.locator('.observation-summary').click();
  await wrongObservation.getByRole('button', { name: '收藏并加入复习' }).click();
  await expect(wrongObservation.getByRole('button', { name: '取消收藏' })).toBeVisible();
  await wrongObservation.getByRole('button', { name: '暂停复习' }).click();
  await expect(wrongObservation.getByRole('button', { name: '恢复复习' })).toBeVisible();
  await wrongObservation.getByRole('button', { name: '恢复复习' }).click();
  await expect(wrongObservation.getByRole('button', { name: '暂停复习' })).toBeVisible();
  const due = (await (await page.request.get('/api/v1/reviews/due?limit=100')).json()).data;
  const ownCardIds = due
    .filter((item: { materialTitle: string }) => item.materialTitle === '公园里的伙伴')
    .map((item: { card: { id: string } }) => item.card.id);
  expect(ownCardIds).toHaveLength(2);
  await page.goto('/reviews?cards=' + encodeURIComponent(ownCardIds.join(',')));
  await expect(page.getByRole('heading', { name: /复习/ }).first()).toBeVisible();
  await expect(page.getByRole('textbox').first()).toBeVisible();
  const replay = page.getByRole('button', { name: '重播当前范围' });
  const reviewAudio = page.locator('audio');
  await replay.click();
  await expect
    .poll(() => reviewAudio.evaluate((el) => !(el as HTMLAudioElement).paused))
    .toBe(true);
  await replay.click();
  await expect
    .poll(() => reviewAudio.evaluate((el) => !(el as HTMLAudioElement).paused))
    .toBe(true);
  await page.getByRole('textbox').first().fill('dogs');
  const submit = page.getByRole('button', { name: /提交/ }).first();
  await submit.click();
  await expect(page.getByRole('button', { name: /记住/ }).first()).toBeVisible();
  await chooseStudioOption(page.getByLabel('播放速度'), '1.2');
  await expect(page.getByRole('button', { name: /记住/ }).first()).toBeVisible();
  await expect(page.getByText(/你的答案：dogs/)).toBeVisible();
  await page.getByRole('button', { name: /记住/ }).first().click();
  await page.getByRole('button', { name: '确认并继续' }).click();
  await expect(page.getByText('已保存本次复习。')).toBeVisible();
  await expect(page.locator('.queue-counter')).toHaveText('2/2');
  await expect(page.getByRole('textbox').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('automatic cloze from material detail, draft rebase, publish and immutable first score', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/materials/import');
  await page.getByLabel('材料标题').fill('Worker 生成练习');
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'worker.wav', mimeType: 'audio/wav', buffer: wav() });
  await page.getByLabel('粘贴文字或字幕').fill(srt);
  const materialId = await submitImportAndOpen(page, 'Worker 生成练习');

  await materialStep(page, 'cloze');
  await automaticClozeMethod(page);
  await expect(page.getByRole('button', { name: 'AI 辅助', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '词汇短语', exact: true }).click();
  const generationResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith('/materials/' + materialId + '/generate') &&
      response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '生成挖空预览', exact: true }).click();
  const generationResultResponse = await generationResponse;
  expect(generationResultResponse.ok()).toBeTruthy();
  const taskId = ((await generationResultResponse.json()).data as { jobId: string }).jobId;
  const generated = await waitForGenerationPreview(page, materialId, taskId);
  const exerciseId = generated.exerciseId;
  const laterText = 'A new ASR transcript is waiting for review.';
  const newRevision = await page.request.post('/api/v1/materials/' + materialId + '/revisions', {
    data: {
      correctedText: laterText,
      transcriptKind: 'transcription',
      status: 'needs_review',
      segments: [
        {
          text: laterText,
          textStartOffset: 0,
          textEndOffset: laterText.length,
          timeStartMs: null,
          timeEndMs: null,
          alignmentStatus: 'unmatched',
        },
      ],
    },
  });
  expect(newRevision.ok()).toBe(true);
  await page.getByRole('button', { name: '手动调整挖空', exact: true }).click();
  await expect(page).toHaveURL(/clozeTab=manual/);

  await expect(page.locator('.blank-edit-main strong').first()).toBeVisible();
  await expect(page.getByRole('group', { name: '逐词选择挖空' })).toContainText(text);
  const sourceAnswers = await page.locator('.blank-edit-main strong').allTextContents();
  expect(sourceAnswers.length).toBeGreaterThan(0);
  const originalBlankCount = sourceAnswers.length;

  await materialStep(page, 'transcript');
  await setSentenceTime(page, 'start', '0:00.100');
  await setSentenceTime(page, 'end', '0:03.900');
  await page.getByRole('button', { name: '保存原文草稿' }).click();
  await expect(page.getByText(/原文草稿已保存/)).toBeVisible();
  await materialStep(page, 'cloze');
  await expect(page.locator('.blank-edit-main strong')).toHaveCount(originalBlankCount);
  await expect(page.locator('.blank-edit-main strong').first()).toHaveText(sourceAnswers[0]!);

  await materialStep(page, 'transcript');
  await completeTranscript(page);
  await expect(page.getByText('第一阶段已完成。现在可以选择手动或自动 / AI 挖空。')).toBeVisible();
  await materialStep(page, 'cloze');
  await materialStep(page, 'overview');
  await page.getByRole('button', { name: '生成学习材料', exact: true }).click();
  await expect(page).toHaveURL(new RegExp('/materials/' + materialId + '(\\?.*)?$'));
  await page.getByRole('button', { name: '开始听写', exact: true }).click();
  await expect(page).toHaveURL(/\/sessions\//);

  const inputs = page.locator('.dictation-input');
  await expect(inputs.first()).toBeVisible();
  await expect(page.locator('.dictation-text')).not.toContainText(sourceAnswers[0]!);
  for (let index = 0; index < originalBlankCount; index += 1) {
    await inputs.nth(index).fill('deliberately_wrong_' + index);
  }
  await page.getByRole('button', { name: '提交本单元并订正', exact: true }).click();
  await expect(page.locator('.unit-review-sentence__score').first()).toHaveText(
    '本句错 ' + originalBlankCount + ' 空',
  );

  const corrections = page.getByPlaceholder('填写订正内容');
  await expect(corrections).toHaveCount(originalBlankCount);
  for (let index = 0; index < originalBlankCount; index += 1) {
    await corrections.nth(index).fill(sourceAnswers[index]!);
  }
  await page.getByRole('button', { name: '保存订正' }).click();
  await expect(page.getByText('订正已保存，首次判分与错空数保持不变。')).toBeVisible();
  await expect(page.locator('.unit-review-sentence__score').first()).toHaveText(
    '本句错 ' + originalBlankCount + ' 空',
  );
  await page.screenshot({ path: '/tmp/listening-desktop.png', fullPage: true });

  const sessionId = page.url().split('/').at(-1)!;
  const response = await page.request.get('/api/v1/sessions/' + sessionId);
  const envelope = await response.json();
  expect(response.ok()).toBe(true);
  expect(envelope.data.attempts[0].wrongBlankCount).toBe(originalBlankCount);
  expect(envelope.data.corrections).toHaveLength(1);
  expect(Object.values(envelope.data.corrections[0].answersByBlank)).toEqual(sourceAnswers);
  expect(errors).toEqual([]);
});

test('plain text stays in transcript preparation until audio and timing are complete', async ({
  page,
}) => {
  await page.goto('/materials/import');
  await page.getByLabel('材料标题').fill('纯文字挖空前校验');
  await page
    .getByLabel('粘贴文字或字幕')
    .fill('The curious children were looking forward to the picnic.');
  const materialId = await submitImportAndOpen(page, '纯文字挖空前校验');
  await expect(
    page
      .getByRole('navigation', { name: '材料制作步骤' })
      .getByRole('button', { name: /制作挖空练习/ }),
  ).toBeDisabled();
  await expect(page).toHaveURL(/step=transcript/);
  await expect(reviewWorkspace(page)).toBeVisible();
  await expect(
    page.getByText('尚未添加音频，无法试听或按波形选区。', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: '生成挖空预览', exact: true })).toHaveCount(0);
  const response = await page.request.post('/api/v1/materials/' + materialId + '/generate', {
    data: { useAI: false, transcribe: false, ratio: 0.2 },
  });
  expect(response.status()).toBe(400);
  const detail = (await (await page.request.get('/api/v1/materials/' + materialId)).json()).data;
  expect(detail.exercises).toHaveLength(0);
});

test('confirming timed alignment before generation preserves blanks through publication', async ({
  page,
}) => {
  const sourceText =
    'The curious children were looking forward to the picnic. They packed fresh sandwiches and carried their baskets through the garden.';
  await page.goto('/materials/import');
  await page.getByLabel('材料标题').fill('确认待复核音频区间');
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'review-timing.wav', mimeType: 'audio/wav', buffer: wav(8) });
  await page.getByLabel('粘贴文字或字幕').fill(sourceText);
  const materialId = await submitImportAndOpen(page, '确认待复核音频区间');

  const revisionResponse = await page.request.post(
    '/api/v1/materials/' + materialId + '/revisions',
    {
      data: {
        correctedText: sourceText,
        transcriptKind: 'provided',
        status: 'needs_review',
        segments: [
          {
            text: sourceText,
            textStartOffset: 0,
            textEndOffset: sourceText.length,
            timeStartMs: 0,
            timeEndMs: 7000,
            alignmentStatus: 'needs_review',
          },
        ],
      },
    },
  );
  const revisionBody = await revisionResponse.text();
  expect(
    revisionResponse.ok(),
    'Revision API returned ' + revisionResponse.status() + ': ' + revisionBody,
  ).toBe(true);
  const revision = JSON.parse(revisionBody).data;
  expect(revision.id).toBeTruthy();
  await page.goto('/materials/' + materialId + '?step=transcript');
  const materialBefore = (await (await page.request.get('/api/v1/materials/' + materialId)).json())
    .data;
  expect(materialBefore.revision.id).toBe(revision.id);
  expect(materialBefore.segments).toHaveLength(1);
  expect(materialBefore.segments[0]).toMatchObject({
    timeStartMs: 0,
    timeEndMs: 7000,
    alignmentStatus: 'needs_review',
  });

  await completeTranscript(page);
  await expect(page.getByText('第一阶段已完成。现在可以选择手动或自动 / AI 挖空。')).toBeVisible();
  const confirmed = (await (await page.request.get('/api/v1/materials/' + materialId)).json()).data;
  revision.id = confirmed.revision.id;
  expect(confirmed.segments[0].alignmentStatus).toBe('manual');

  await materialStep(page, 'cloze');
  await automaticClozeMethod(page);
  const generationRequest = page.waitForRequest(
    (request) =>
      request.method() === 'POST' &&
      request.url().endsWith('/materials/' + materialId + '/generate'),
  );
  const generationResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith('/materials/' + materialId + '/generate') &&
      response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '生成挖空预览', exact: true }).click();
  const response = await generationResponse;
  expect(response.ok()).toBeTruthy();
  expect((await generationRequest).postDataJSON().materialRevisionId).toBe(revision.id);
  const taskId = ((await response.json()).data as { jobId: string }).jobId;
  const generated = await waitForGenerationPreview(page, materialId, taskId);
  const exerciseId = generated.exerciseId;
  const exerciseBefore = generated.exercise;
  expect(exerciseBefore.exerciseVersion.materialRevisionId).toBe(revision.id);
  expect(exerciseBefore.blanks.length).toBeGreaterThan(0);
  const originalBlankContent = exerciseBefore.blanks
    .map((blank: { answer: string; startOffset: number; endOffset: number }) => ({
      answer: blank.answer,
      startOffset: blank.startOffset,
      endOffset: blank.endOffset,
    }))
    .sort(
      (left: { startOffset: number }, right: { startOffset: number }) =>
        left.startOffset - right.startOffset,
    );
  await page.getByRole('button', { name: '手动调整挖空', exact: true }).click();
  await expect(page).toHaveURL(/clozeTab=manual/);
  await materialStep(page, 'transcript');
  await expect(currentTimeInput(page, 'start')).toHaveValue('0:00.000');
  await expect(currentTimeInput(page, 'end')).toHaveValue('0:07.000');
  await completeTranscript(page);
  await expect(page.getByText('第一阶段已完成。现在可以选择手动或自动 / AI 挖空。')).toBeVisible();

  const materialAfter = (await (await page.request.get('/api/v1/materials/' + materialId)).json())
    .data;
  expect(materialAfter.revision.status).toBe('ready');
  expect(materialAfter.segments).toHaveLength(1);
  expect(materialAfter.segments[0]).toMatchObject({
    timeStartMs: 0,
    timeEndMs: 7000,
    alignmentStatus: 'manual',
  });
  const exerciseAfter = (await (await page.request.get('/api/v1/exercises/' + exerciseId)).json())
    .data;
  expect(exerciseAfter.exerciseVersion.materialRevisionId).toBe(materialAfter.revision.id);
  const preservedBlankContent = exerciseAfter.blanks
    .map((blank: { answer: string; startOffset: number; endOffset: number }) => ({
      answer: blank.answer,
      startOffset: blank.startOffset,
      endOffset: blank.endOffset,
    }))
    .sort(
      (left: { startOffset: number }, right: { startOffset: number }) =>
        left.startOffset - right.startOffset,
    );
  expect(preservedBlankContent).toEqual(originalBlankContent);
});

test('one shared waveform keeps multiple cue ranges separate through selection and save', async ({
  page,
}) => {
  await observeAudioElements(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/materials/import');
  await page.getByLabel('材料标题').fill('共享时间轴片段定位');
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'range.wav', mimeType: 'audio/wav', buffer: wav(8) });
  await page
    .getByLabel('粘贴文字或字幕')
    .fill(
      'The cats are resting quietly.\n\nThe birds are singing outside.\n\nThe children are playing nearby.',
    );
  await submitImportAndOpen(page, '共享时间轴片段定位');
  await materialStep(page, 'transcript');
  const editor = page.locator('.audio-alignment-editor');
  const waveform = editor.getByRole('group', { name: '音频波形与字幕时间轴' });
  await expect(editor).toBeVisible();
  await expect(editor.getByRole('button', { name: '播放音频', exact: true })).toBeEnabled({
    timeout: 15000,
  });
  await selectSentence(page, 0);
  await expect(currentTimeInput(page, 'start')).toHaveValue('0:00.000');
  await expect(currentTimeInput(page, 'end')).toHaveValue('');

  await editor.getByRole('button', { name: '框选本句范围', exact: true }).click();
  const box = (await waveform.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => sentenceTimeSeconds(page, 'start')).toBeGreaterThan(0.6);
  expect(await sentenceTimeSeconds(page, 'start')).toBeLessThan(1.0);
  expect(await sentenceTimeSeconds(page, 'end')).toBeGreaterThan(2.2);
  expect(await sentenceTimeSeconds(page, 'end')).toBeLessThan(2.6);
  await expect(waveform.locator('[part~="region"]')).toHaveCount(1);

  await setSentenceTime(page, 'start', '0:00.000');
  await selectSentence(page, 1);
  await expect(currentTimeInput(page, 'start')).toHaveValue('0:02.400');
  await setSentenceTime(page, 'start', '0:03.200');
  await setSentenceTime(page, 'end', '0:04.100');
  await expect(waveform.locator('[part~="region"]')).toHaveCount(2);

  await selectSentence(page, 0);
  await waveform.scrollIntoViewIfNeeded();
  const firstRegion = waveform.locator('[part~="region"]').first();
  const rightHandle = firstRegion.locator('[part~="region-handle-right"]');
  const handleBox = (await rightHandle.boundingBox())!;
  const currentWaveBox = (await waveform.boundingBox())!;
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    currentWaveBox.x + currentWaveBox.width * 0.34,
    currentWaveBox.y + currentWaveBox.height * 0.5,
    { steps: 12 },
  );
  await page.mouse.up();
  await expect.poll(() => sentenceTimeSeconds(page, 'end')).toBeGreaterThan(2.5);
  expect(await sentenceTimeSeconds(page, 'end')).toBeLessThan(2.9);
  await selectSentence(page, 1);
  await expect(currentTimeInput(page, 'start')).toHaveValue('0:03.200');
  await expect(currentTimeInput(page, 'end')).toHaveValue('0:04.100');
  await expect(waveform.locator('[part~="region"]')).toHaveCount(2);

  const mediaHandle = (
    await page.evaluateHandle(() => {
      const registry = window.__alignmentAudioElements;
      return registry[registry.length - 1] ?? null;
    })
  ).asElement()!;
  expect(await trackedAudioCount(page)).toBe(1);
  await selectSentence(page, 1);
  await expect(editor.locator('.alignment-cue-number')).toHaveText('02');
  await expect(editor.locator('.alignment-playhead')).toHaveText('0:03.2');
  expect(
    await page.evaluate((candidate) => {
      const registry = window.__alignmentAudioElements;
      return registry.length === 1 && registry[0] === candidate;
    }, mediaHandle),
  ).toBe(true);

  await page.getByRole('button', { name: '保存原文草稿' }).click();
  await expect(page.getByText(/原文草稿已保存/)).toBeVisible();
  await page.reload();
  await selectSentence(page, 0);
  await expect(currentTimeInput(page, 'start')).toHaveValue('0:00.000');
  const savedFirstEnd = await sentenceTimeSeconds(page, 'end');
  expect(savedFirstEnd).toBeGreaterThan(2.5);
  expect(savedFirstEnd).toBeLessThan(2.9);
  await selectSentence(page, 1);
  await expect(currentTimeInput(page, 'start')).toHaveValue('0:03.200');
  await expect(currentTimeInput(page, 'end')).toHaveValue('0:04.100');
  await selectSentence(page, 2);
  await expect(currentTimeInput(page, 'start')).toHaveValue('0:04.100');
  await expect(currentTimeInput(page, 'end')).toHaveValue('');
  expect(errors).toEqual([]);
});

test('playhead cutting defaults next starts and continues playback across cues', async ({
  page,
}) => {
  await observeAudioElements(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/materials/import');
  await page.getByLabel('材料标题').fill('播放头连续切句');
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'continuous.wav', mimeType: 'audio/wav', buffer: wav(8) });
  await page
    .getByLabel('粘贴文字或字幕')
    .fill(
      'The first sentence starts here.\n\nThe second sentence follows.\n\nThe last sentence finishes.',
    );
  await submitImportAndOpen(page, '播放头连续切句');
  await materialStep(page, 'transcript');
  const editor = page.locator('.audio-alignment-editor');
  const waveform = editor.getByRole('group', { name: '音频波形与字幕时间轴' });
  await selectSentence(page, 0);
  await expect(editor.getByRole('button', { name: '播放音频', exact: true })).toBeEnabled({
    timeout: 15000,
  });
  await expect(currentTimeInput(page, 'start')).toHaveValue('0:00.000');
  const media = (
    await page.evaluateHandle(() => {
      const registry = window.__alignmentAudioElements;
      return registry[registry.length - 1] ?? null;
    })
  ).asElement()!;

  await editor.getByRole('button', { name: '播放音频', exact: true }).click();
  await expect(editor.getByRole('button', { name: '暂停音频', exact: true })).toBeVisible();
  await clickAtPlaybackTime(
    editor.getByRole('button', { name: '切到下一句', exact: true }),
    media,
    2.4,
  );
  await expect(editor.locator('.alignment-cue-number')).toHaveText('02');
  await expect(currentTimeInput(page, 'start')).toHaveValue('0:02.400');
  await expect
    .poll(() => media.evaluate((element) => !(element as HTMLAudioElement).paused))
    .toBe(true);
  await expect
    .poll(() => media.evaluate((element) => (element as HTMLAudioElement).currentTime))
    .toBeGreaterThan(2.4);

  const box = (await waveform.boundingBox())!;
  await waveform.click({ position: { x: box.width * 0.5, y: box.height * 0.55 } });
  await editor.press('t');
  await expect(editor.locator('.alignment-cue-number')).toHaveText('03');
  const thirdStart = await sentenceTimeSeconds(page, 'start');
  expect(thirdStart).toBeGreaterThan(3.7);
  expect(thirdStart).toBeLessThan(4.5);
  await expect
    .poll(() => media.evaluate((element) => !(element as HTMLAudioElement).paused))
    .toBe(true);

  await setCurrentTime(media, 5.5);
  await editor.getByRole('button', { name: '标记结束', exact: true }).click();
  await expect(currentTimeInput(page, 'end')).not.toHaveValue('');
  const thirdEnd = await sentenceTimeSeconds(page, 'end');
  expect(thirdEnd).toBeGreaterThan(5.3);
  expect(thirdEnd).toBeLessThan(5.8);
  await selectSentence(page, 1);
  const secondEnd = await sentenceTimeSeconds(page, 'end');
  expect(secondEnd).toBe(thirdStart);
  await page.getByRole('button', { name: '保存原文草稿' }).click();
  await expect(page.getByText(/原文草稿已保存/)).toBeVisible();
  await page.reload();
  await selectSentence(page, 0);
  await expect(currentTimeInput(page, 'start')).toHaveValue('0:00.000');
  await expect(currentTimeInput(page, 'end')).toHaveValue('0:02.400');
  await selectSentence(page, 1);
  await expect(currentTimeInput(page, 'start')).toHaveValue('0:02.400');
  expect(await sentenceTimeSeconds(page, 'end')).toBe(secondEnd);
  await selectSentence(page, 2);
  expect(await sentenceTimeSeconds(page, 'start')).toBe(thirdStart);
  expect(await sentenceTimeSeconds(page, 'end')).toBe(thirdEnd);
  expect(errors).toEqual([]);
});

test('native fallback keeps one player for cue selection marking and continuous cutting', async ({
  page,
}) => {
  // Without server peaks the editor decodes the file; failing both forces the native fallback.
  await page.route('**/api/v1/media/*/waveform', (route) => route.fulfill({ status: 503 }));
  await page.addInitScript(() => {
    AudioContext.prototype.decodeAudioData = () =>
      Promise.reject(new DOMException('Synthetic decoder failure', 'EncodingError'));
  });
  await page.goto('/materials/import');
  await page.getByLabel('材料标题').fill('原生音频定位回退');
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'fallback.wav', mimeType: 'audio/wav', buffer: wav(8) });
  await page
    .getByLabel('粘贴文字或字幕')
    .fill(
      'We listen and choose the playback range.\n\nThe next sentence has a separate range.\n\nThe last sentence follows both.',
    );
  await submitImportAndOpen(page, '原生音频定位回退');
  await materialStep(page, 'transcript');
  const editor = page.locator('.audio-alignment-editor');
  const audio = editor.locator('audio.segment-audio-native');
  await expect(editor.getByRole('group', { name: '音频控制', exact: true })).toBeVisible({
    timeout: 15000,
  });
  await selectSentence(page, 0);
  const originalPlayer = (await audio.elementHandle())!;
  await expect(currentTimeInput(page, 'start')).toHaveValue('0:00.000');
  await editor.getByRole('button', { name: '播放音频', exact: true }).click();
  await expect
    .poll(() => originalPlayer.evaluate((element) => !(element as HTMLAudioElement).paused))
    .toBe(true);
  const cutNext = editor.getByRole('button', { name: '切到下一句', exact: true });
  await clickAtPlaybackTime(cutNext, originalPlayer, 1.2);
  await expect(editor.locator('.alignment-cue-number')).toHaveText('02');
  await expect(currentTimeInput(page, 'start')).toHaveValue('0:01.200');
  await expect
    .poll(() => originalPlayer.evaluate((element) => !(element as HTMLAudioElement).paused))
    .toBe(true);
  await clickAtPlaybackTime(cutNext, originalPlayer, 2.6);
  await expect(editor.locator('.alignment-cue-number')).toHaveText('03');
  await expect(currentTimeInput(page, 'start')).toHaveValue('0:02.600');
  await expect
    .poll(() => originalPlayer.evaluate((element) => !(element as HTMLAudioElement).paused))
    .toBe(true);

  await selectSentence(page, 1);
  await expect
    .poll(() => originalPlayer.evaluate((element) => (element as HTMLAudioElement).paused))
    .toBe(true);
  await expect
    .poll(() => originalPlayer.evaluate((element) => (element as HTMLAudioElement).currentTime))
    .toBeGreaterThanOrEqual(1.19);
  expect(await audio.count()).toBe(1);
  expect(await originalPlayer.evaluate((element) => element.isConnected)).toBe(true);

  await setCurrentTime(originalPlayer, 1.5);
  await editor.getByRole('button', { name: '标记开始', exact: true }).click();
  await setCurrentTime(originalPlayer, 3.2);
  await editor.getByRole('button', { name: '标记结束', exact: true }).click();
  await expect(currentTimeInput(page, 'start')).toHaveValue('0:01.500');
  await expect(currentTimeInput(page, 'end')).toHaveValue('0:03.200');
});

test('settings backup controls and mobile layout remain usable', async ({ page }, testInfo) => {
  const createdRule = await page.request.post('/api/v1/import-rules', {
    data: {
      name: 'Backup round-trip fixture',
      match: { channel: 'local', extensions: ['srt'] },
      options: { language: { sourceLanguage: 'en' } },
    },
  });
  expect(createdRule.ok()).toBeTruthy();
  const rule = (await createdRule.json()).data;
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: /设置/ }).first()).toBeVisible();
  await page.getByRole('link', { name: '存储与数据备份' }).click();
  await page
    .getByRole('button', { name: /创建.*备份|完整备份|立即备份/ })
    .first()
    .click();
  const download = page
    .getByRole('region', { name: '数据备份与恢复' })
    .getByRole('link', { name: '下载备份' })
    .first();
  await expect(download).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await download.click();
  const backupDownload = await downloadPromise;
  const backupPath = await backupDownload.path();
  expect(backupPath).toBeTruthy();
  expect((await page.request.delete('/api/v1/import-rules/' + rule.id)).ok()).toBeTruthy();
  await page.getByLabel('备份 ZIP 文件', { exact: true }).setInputFiles(backupPath!);
  await expect(page.getByText(/备份校验通过/)).toBeVisible();
  const confirmTrigger = page.getByRole('button', { name: '确认恢复' });
  await confirmTrigger.click();
  await acceptStudioConfirmation(confirmTrigger);
  await expect(page.getByText(/恢复已完成/)).toBeVisible({ timeout: 30000 });
  const restoredRules = await page.request.get('/api/v1/import-rules');
  expect(restoredRules.ok()).toBeTruthy();
  expect((await restoredRules.json()).data).toContainEqual(
    expect.objectContaining({ id: rule.id, name: rule.name }),
  );
  expect((await page.request.delete('/api/v1/import-rules/' + rule.id)).ok()).toBeTruthy();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/materials');
  await expect(page.getByRole('heading', { name: '材料库', exact: true })).toBeVisible();
  await expect(
    page
      .locator('.material-row')
      .first()
      .or(page.getByText('材料库还没有内容', { exact: true })),
  ).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('mobile-materials.png'), fullPage: true });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
});

test('discovery renders configured sources beyond the built-in sites', async ({ page }) => {
  const sourceId = 'fixture_profile';
  const sourceUrl = 'https://lessons.example.test/course/one';
  await page.route('**/api/v1/sources', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: sourceId,
            title: '规则来源示例',
            subtitle: 'Configured source',
            description: '由来源规则提供的课程',
            color: 'mint',
            ruleRevision: 3,
          },
        ],
        requestId: 'fixture',
      },
    }),
  );
  await page.route('**/api/v1/sources/' + sourceId + '/candidates', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: sourceUrl,
            sourceItemId: sourceUrl,
            sourceId,
            title: '配置规则里的课程',
            sourceUrl,
            summary: 'A synthetic lesson',
          },
        ],
        requestId: 'fixture',
      },
    }),
  );
  let imported: unknown;
  await page.route('**/api/v1/sources/' + sourceId + '/import', async (route) => {
    imported = route.request().postDataJSON();
    await route.fulfill({
      status: 202,
      json: { data: { jobId: 'fixture-job' }, requestId: 'fixture' },
    });
  });
  await page.goto('/discover?tab=sources');
  await expect(page.getByRole('heading', { name: '规则来源示例 候选材料' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '配置规则里的课程' })).toBeVisible();
  await page.locator('.candidate-actions button').click();
  await expect(page).toHaveURL(/\/jobs$/);
  expect(imported).toEqual({ sourceItemId: sourceUrl });
});
