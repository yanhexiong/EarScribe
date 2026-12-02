import { test, expect, type Page } from '@playwright/test';
import { chooseStudioOption } from './studio-controls';

function sampleAudio() {
  const rate = 8000,
    samples = rate * 8,
    bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++)
    bytes.writeInt16LE(Math.round(Math.sin((i / rate) * 440 * Math.PI * 2) * 1000), 44 + i * 2);
  return bytes;
}

async function createUnit(page: Page) {
  const imported = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: '书架双句材料',
      format: 'srt',
      text: '1\n00:00:00,000 --> 00:00:04,000\nWe have two dogs.\n\n2\n00:00:04,000 --> 00:00:08,000\nI look forward to it.\n',
      audio: { name: 'bookshelf.wav', mimeType: 'audio/wav', buffer: sampleAudio() },
    },
  });
  expect(imported.ok()).toBeTruthy();
  const { materialId } = (await imported.json()).data;
  const material = (await (await page.request.get('/api/v1/materials/' + materialId)).json()).data;
  const published = await page.request.post(
    '/api/v1/revisions/' + material.revision.id + '/publish',
    { data: { expectedVersion: material.revision.version } },
  );
  expect(published.ok()).toBeTruthy();
  const draft = await page.request.post('/api/v1/exercises', {
    data: {
      materialId,
      materialRevisionId: material.revision.id,
      title: '一个完整学习单元',
      segmentIds: material.segments.map((s: { id: string }) => s.id),
      blanks: [
        {
          segmentId: material.segments[0].id,
          startOffset: 12,
          endOffset: 16,
          partOfSpeechHint: 'noun',
          metadataSource: 'user',
        },
        { segmentId: material.segments[1].id, startOffset: 2, endOffset: 17 },
      ],
    },
  });
  expect(draft.ok()).toBeTruthy();
  const exercise = (await draft.json()).data;
  const publish = await page.request.post(
    '/api/v1/exercises/' + exercise.exerciseVersion.id + '/publish',
    { data: { expectedVersion: exercise.exerciseVersion.version } },
  );
  expect(publish.ok()).toBeTruthy();
  return { material, exercise };
}

test('bookshelf catalog → daily plan → whole unit → editable error classification', async ({
  page,
}, testInfo) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const { material, exercise } = await createUnit(page);
  await page.goto('/collections');
  await expect(page.getByRole('heading', { name: '合集', exact: true })).toBeVisible();
  const newShelf = page.getByRole('button', { name: /新建合集/ });
  if (await newShelf.isVisible()) await newShelf.click();
  await page.getByLabel('合集名称', { exact: true }).fill('每天一本听力书');
  await page.getByRole('button', { name: /创建合集/ }).click();
  await expect(page).toHaveURL(/\/collections\/shelf_/);
  await page.getByRole('button', { name: '新建目录', exact: true }).click();
  await page.getByLabel('目录名称').fill('第一章');
  await page.getByRole('button', { name: '创建目录', exact: true }).click();
  await expect(page.getByText('第一章', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '加入材料', exact: true }).click();
  await chooseStudioOption(
    page.getByRole('combobox', { name: '材料版本', exact: true }),
    material.revision.id,
  );
  await chooseStudioOption(
    page.getByRole('combobox', { name: '听写练习', exact: true }),
    exercise.exerciseVersion.id,
  );
  await page.getByLabel('单元名称').fill('第一节：完整听写');
  await chooseStudioOption(page.getByRole('combobox', { name: '放入目录', exact: true }), {
    label: '第一章',
  });
  await page.getByRole('button', { name: '加入目录', exact: true }).click();
  await expect(page.getByText('第一节：完整听写', { exact: true })).toBeVisible();
  const shelfId = page.url().split('/').at(-1)!;
  await page.reload();
  await expect(page.getByText('第一节：完整听写', { exact: true })).toBeVisible();
  const settings = (await (await page.request.get('/api/v1/daily-plan/settings')).json()).data;
  await page.request.patch('/api/v1/daily-plan/settings', {
    data: {
      expectedVersion: settings.version,
      dailyMinutes: 20,
      shelfIds: [shelfId],
      includeReviews: true,
    },
  });
  // The bookshelf entry becomes available as soon as the plan request returns.
  await page.route('**/api/v1/daily-plan/today', async (route) => {
    if (route.request().method() === 'GET') {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    await route.continue();
  });
  await page.goto('/plan');
  await page
    .getByTestId('plan-task')
    .filter({ hasText: '第一节：完整听写' })
    .getByRole('button', { name: '开始听写', exact: true })
    .click();
  await expect(page).toHaveURL(/\/sessions\//);
  const sessionId = page.url().split('/').at(-1)!;
  await expect(page.locator('.unit-sentence')).toHaveCount(2);
  await expect(page.getByRole('button', { name: /提交本句|跳过本句/ })).toHaveCount(0);
  await expect(
    page.locator('.unit-sentence').nth(1).locator('.blank-word-slots__line'),
  ).toHaveCount(3);
  await expect(page.locator('.unit-sheet')).not.toContainText('dogs');
  await expect(page.locator('.unit-sheet')).not.toContainText('look forward to');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))
    .toBe(true);
  await page.screenshot({
    path: testInfo.outputPath('listening-unit-mobile.png'),
    fullPage: true,
    animations: 'disabled',
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: testInfo.outputPath('listening-whole-unit.png'), fullPage: true });

  await page.getByRole('button', { name: '连续播放本单元', exact: true }).click();
  const audio = page.locator('audio');
  await expect
    .poll(() => audio.evaluate((element) => !(element as HTMLAudioElement).paused))
    .toBe(true);
  await audio.evaluate((element) => {
    const audio = element as HTMLAudioElement;
    audio.currentTime = 4.2;
    audio.dispatchEvent(new Event('timeupdate'));
  });
  await expect
    .poll(() => audio.evaluate((element) => !(element as HTMLAudioElement).paused))
    .toBe(true);
  await page.getByRole('button', { name: '重听第 2 句', exact: true }).click();
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentTime))
    .toBeGreaterThanOrEqual(4);
  await page.getByRole('button', { name: '播放完整原音频', exact: true }).click();
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentTime))
    .toBeLessThan(2);
  await audio.evaluate((element) => (element as HTMLAudioElement).pause());
  await page.getByLabel('第 1 个空', { exact: true }).fill('dog');
  await page.getByLabel('第 1 个空', { exact: true }).press('Enter');
  await expect(page.getByLabel('第 2 个空', { exact: true })).toBeFocused();
  // Sentence mode: Enter on a sentence's last blank moves on and plays the next sentence.
  await page.getByLabel('逐句模式').check();
  await page.getByLabel('第 1 个空', { exact: true }).press('Enter');
  await expect(page.getByLabel('第 2 个空', { exact: true })).toBeFocused();
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentTime))
    .toBeGreaterThanOrEqual(4);
  await audio.evaluate((element) => (element as HTMLAudioElement).pause());
  await page.getByLabel('逐句模式').uncheck();
  const before = (await (await page.request.get('/api/v1/sessions/' + sessionId)).json()).data;
  expect(before.attempts).toHaveLength(0);
  await page.getByLabel('第 2 个空', { exact: true }).fill('look forward');
  await expect(page.getByText('草稿已自动保存', { exact: true })).toBeVisible();
  await expect
    .poll(async () => {
      const response = await page.request.get('/api/v1/sessions/' + sessionId);
      const { data } = await response.json();
      return data.draft.answersByBlank[exercise.blanks[1].id];
    })
    .toBe('look forward');
  await page.reload();
  await expect(page.getByLabel('第 1 个空', { exact: true })).toHaveValue('dog');
  await expect(page.getByLabel('第 2 个空', { exact: true })).toHaveValue('look forward');
  await page.getByRole('button', { name: '提交本单元并订正', exact: true }).click();
  await expect(page.getByText('本单元共 2 空，错 2 空。', { exact: true })).toBeVisible();
  const after = (await (await page.request.get('/api/v1/sessions/' + sessionId)).json()).data;
  expect(after.session.status).toBe('completed');
  expect(after.attempts).toHaveLength(2);
  // Whole-unit review: both wrong blanks on one page, corrections typed inline.
  const corrections = page.getByPlaceholder('填写订正内容');
  await expect(corrections).toHaveCount(2);
  const firstCorrection = page.locator('.correction-row').first();
  await expect(firstCorrection).toContainText('名词复数遗漏');
  await expect(firstCorrection).toContainText('dog');
  await page.getByRole('button', { name: '重听第 2 句', exact: true }).click();
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentTime))
    .toBeGreaterThanOrEqual(4);
  await firstCorrection.getByText('调整分类', { exact: true }).click();
  await firstCorrection.getByLabel('名词复数遗漏', { exact: true }).uncheck();
  await firstCorrection.getByLabel('拼写差异候选', { exact: true }).check();
  await corrections.first().fill('dogs');
  await corrections.first().press('Enter');
  await expect(corrections.nth(1)).toBeFocused();
  await expect(page.getByText('已订正 1 / 2 空', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '保存订正', exact: true }).click();
  await expect(
    page.getByText('订正已保存，首次判分与错空数保持不变。', { exact: true }),
  ).toBeVisible();
  const corrected = (
    await (await page.request.get('/api/v1/errors?attemptId=' + after.attempts[0].id)).json()
  ).data;
  expect(corrected[0].analysis.formLabels[0].tag).toBe('spelling_difference_candidate');
  const preserved = (await (await page.request.get('/api/v1/sessions/' + sessionId)).json()).data;
  expect(preserved.attempts[0].wrongBlankCount).toBe(1);
  expect(preserved.attempts[0].outcomes[0].answer).toBe('dog');
  expect(preserved.corrections[0].answersByBlank[exercise.blanks[0].id]).toBe('dogs');
  await page.screenshot({
    path: testInfo.outputPath('listening-unit-correction.png'),
    fullPage: true,
  });
  await page.goto('/plan');
  await expect(page.locator('.library-plan-tasks')).toContainText('已完成');
  await page.getByRole('button', { name: '重新安排', exact: true }).click();
  await expect(page.getByRole('link', { name: /开始复习/ }).first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('listening-daily-plan.png'), fullPage: true });
  const reviewLink = page.getByRole('link', { name: /开始复习/ }).first();
  const reviewHref = await reviewLink.getAttribute('href');
  const cardId = new URL(reviewHref!, 'http://localhost').searchParams.get('cards')!;
  const target = (await (await page.request.get('/api/v1/reviews/due?cards=' + cardId)).json())
    .data[0];
  await reviewLink.click();
  await expect(page.getByRole('textbox').first()).toBeVisible();
  await expect(page.locator('.blank-word-slots__line')).toHaveCount(target.targetBlank.wordCount);
  await page.getByRole('textbox').first().fill('unknown');
  await page.getByRole('button', { name: '提交答案', exact: true }).click();
  await expect(page.getByRole('button', { name: /确认并继续/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: '提交答案', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /确认并继续/ }).click();
  const reviewedPlan = (await (await page.request.get('/api/v1/daily-plan/today')).json()).data;
  expect(
    reviewedPlan.tasks.find((task: { reviewCardId: string }) => task.reviewCardId === cardId)
      .status,
  ).toBe('completed');

  await page.goto('/collections/' + shelfId);
  const completedUnit = page
    .locator('[data-testid="shelf-entry"]')
    .filter({ hasText: '第一节：完整听写' });
  await expect(completedUnit.getByRole('button', { name: '再练一次', exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('listening-bookshelf.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))
    .toBe(true);
  const moveEntryButton = completedUnit.getByRole('button', { name: '上移 第一节：完整听写' });
  const moveEntryBox = await moveEntryButton.boundingBox();
  expect(moveEntryBox?.width).toBeGreaterThanOrEqual(36);
  expect(moveEntryBox?.height).toBeGreaterThanOrEqual(36);
  expect(pageErrors).toEqual([]);
});
