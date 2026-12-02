import { expect, test } from '@playwright/test';
import type { Attempt, ErrorDetail, SessionDetail } from '@listening/contracts';

const sessionId = 'session_round29_keyboard';
const exerciseId = 'exercise_round29_keyboard';
const versionId = 'exercise_version_round29_keyboard';
const materialId = 'material_round29_keyboard';
const revisionId = 'revision_round29_keyboard';
const segmentId = 'segment_round29_keyboard';
const firstBlankId = 'blank_round29_geese';
const secondBlankId = 'blank_round29_valleys';
const startedAt = '2026-10-31T10:00:00.000Z';
const sourceText = 'The geese travel across valleys.';

function syntheticAudio(seconds = 8) {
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
      Math.round(Math.sin((index / sampleRate) * 440 * 2 * Math.PI) * 600),
      44 + index * 2,
    );
  return bytes;
}

function makeSession(): SessionDetail & { mediaId: string } {
  return {
    session: {
      id: sessionId,
      learnerId: 'learner_round29',
      exerciseVersionId: versionId,
      status: 'in_progress',
      currentSegmentId: segmentId,
      startedAt,
      completedAt: null,
      version: 1,
    },
    exercise: {
      id: exerciseId,
      learnerId: 'learner_round29',
      materialId,
      createdAt: startedAt,
      archivedAt: null,
    },
    exerciseVersion: {
      id: versionId,
      exerciseId,
      versionNumber: 1,
      version: 1,
      materialRevisionId: revisionId,
      title: '第29轮键盘听写练习',
      mode: 'manual',
      status: 'ready',
      segmentIds: [segmentId],
      blankIds: [firstBlankId, secondBlankId],
      generationSettings: {},
      createdAt: startedAt,
      publishedAt: startedAt,
    },
    segments: [
      {
        id: segmentId,
        ordinal: 0,
        clozeText: `The {{blank:${firstBlankId}}} travel across {{blank:${secondBlankId}}}.`,
        timeStartMs: 0,
        timeEndMs: 2000,
      },
    ],
    blanks: [
      { id: firstBlankId, segmentId, wordCount: 1 },
      { id: secondBlankId, segmentId, wordCount: 1 },
    ],
    draft: {
      id: 'draft_round29_keyboard',
      sessionId,
      version: 1,
      answersByBlank: {},
      currentSegmentId: segmentId,
      audioPositionMs: 0,
      updatedAt: startedAt,
    },
    attempts: [],
    corrections: [],
    mediaId: 'media_round29_keyboard',
  };
}

function makeAttempt(answersByBlank: Record<string, string>): Attempt {
  const outcomes = [
    {
      blankId: firstBlankId,
      answer: answersByBlank[firstBlankId] ?? '',
      state: answersByBlank[firstBlankId]?.trim() ? ('answered' as const) : ('empty' as const),
      expectedAnswer: 'geese',
      isCorrect: answersByBlank[firstBlankId]?.trim().toLowerCase() === 'geese',
    },
    {
      blankId: secondBlankId,
      answer: answersByBlank[secondBlankId] ?? '',
      state: answersByBlank[secondBlankId]?.trim() ? ('answered' as const) : ('empty' as const),
      expectedAnswer: 'valleys',
      isCorrect: answersByBlank[secondBlankId]?.trim().toLowerCase() === 'valleys',
    },
  ];
  const correctBlankCount = outcomes.filter((outcome) => outcome.isCorrect).length;
  return {
    id: 'attempt_round29_keyboard',
    learnerId: 'learner_round29',
    sessionId,
    exerciseVersionId: versionId,
    segmentId,
    submissionId: 'submission_round29_keyboard',
    answersByBlank,
    skippedBlankIds: [],
    outcomes,
    submittedBlankCount: outcomes.length,
    correctBlankCount,
    wrongBlankCount: outcomes.length - correctBlankCount,
    submittedAt: new Date().toISOString(),
  };
}

test('keyboard dictation submits the unit and distinguishes correct and wrong answers without color', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let current = makeSession();
  let submittedAnswers: Record<string, string> | null = null;

  await page.route('**/api/v1/settings', (route) =>
    route.fulfill({ json: { data: { preferences: { playbackRate: 1 } } } }),
  );
  await page.route(`**/api/v1/sessions/${sessionId}`, async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { data: current } });
    return route.fallback();
  });
  await page.route(`**/api/v1/sessions/${sessionId}/draft`, async (route) => {
    const input = route.request().postDataJSON() as { answersByBlank: Record<string, string> };
    current = {
      ...current,
      draft: {
        ...current.draft,
        version: current.draft.version + 1,
        answersByBlank: input.answersByBlank,
        updatedAt: new Date().toISOString(),
      },
    };
    await route.fulfill({ json: { data: current.draft } });
  });
  await page.route(`**/api/v1/sessions/${sessionId}/submit`, async (route) => {
    const input = route.request().postDataJSON() as { answersByBlank: Record<string, string> };
    submittedAnswers = input.answersByBlank;
    current = {
      ...current,
      session: {
        ...current.session,
        status: 'completed',
        version: 2,
        completedAt: new Date().toISOString(),
      },
      attempts: [makeAttempt(input.answersByBlank)],
    };
    await route.fulfill({ json: { data: current } });
  });
  await page.route('**/api/v1/errors**', async (route) => {
    const observation: ErrorDetail['observation'] = {
      id: 'observation_round29_valleys',
      learnerId: 'learner_round29',
      learningItemId: 'learning_item_round29_valleys',
      source: 'dictation',
      attemptId: 'attempt_round29_keyboard',
      reviewAttemptId: null,
      blankId: secondBlankId,
      canonicalAnswer: 'valleys',
      rawAnswer: 'valeys',
      responseState: 'answered',
      context: {
        materialId,
        materialRevisionId: revisionId,
        exerciseVersionId: versionId,
        segmentId,
        segmentText: sourceText,
        timeStartMs: 0,
        timeEndMs: 2000,
        blankStartOffset: sourceText.indexOf('valleys'),
        blankEndOffset: sourceText.length - 1,
      },
      observedAt: new Date().toISOString(),
      invalidatedAt: null,
      invalidationReason: null,
    };
    const detail: ErrorDetail = {
      observation,
      analysis: null,
      learningItem: {
        id: 'learning_item_round29_valleys',
        learnerId: 'learner_round29',
        version: 1,
        contextKey: 'round29-context',
        exerciseVersionId: versionId,
        segmentId,
        blankId: secondBlankId,
        targetText: 'valleys',
        lexicalKey: 'valley',
        favorite: false,
        paused: false,
        createdAt: startedAt,
        updatedAt: startedAt,
        archivedAt: null,
      },
      relatedGroups: [],
    };
    await route.fulfill({ json: { data: [detail] } });
  });
  await page.route('**/api/v1/media/media_round29_keyboard', (route) =>
    route.fulfill({ status: 200, contentType: 'audio/wav', body: syntheticAudio() }),
  );

  await page.goto(`/sessions/${sessionId}`);
  const first = page.getByLabel('第 1 个空', { exact: true });
  const second = page.getByLabel('第 2 个空', { exact: true });
  await expect(first).toBeVisible();
  await expect(page.getByRole('heading', { name: '第29轮键盘听写练习' })).toBeVisible();
  await expect(page.locator('.dictation-text')).not.toContainText('geese');
  await expect(page.locator('.dictation-text')).not.toContainText('valleys');
  await expect(page.getByRole('button', { name: '查看答案' })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(900);
  await expect.poll(() => first.evaluate((node) => getComputedStyle(node).fontSize)).toBe('15px');
  await expect
    .poll(() =>
      page
        .locator('.dictation-text')
        .first()
        .evaluate((node) => getComputedStyle(node).fontSize),
    )
    .toBe('15px');
  await page.getByLabel('逐句模式').check();

  const audio = page.locator('audio');
  await audio.evaluate((node) =>
    node.addEventListener(
      'playing',
      () => node.setAttribute('data-round29-playback-started', 'true'),
      { once: true },
    ),
  );
  await page.getByRole('button', { name: '连续播放本单元' }).click();
  await expect(audio).toHaveAttribute('data-round29-playback-started', 'true');
  await audio.evaluate((node) => (node as HTMLAudioElement).pause());

  await first.focus();
  await page.keyboard.type('geese');
  await page.keyboard.press('Enter');
  await expect(second).toBeFocused();
  await page.keyboard.type('valeys');
  await page.keyboard.press('Enter');
  const submit = page.getByRole('button', { name: '提交本单元并订正', exact: true });
  await expect(submit).toBeFocused();
  await page.keyboard.press('Enter');

  await expect.poll(() => submittedAnswers).not.toBeNull();
  expect(submittedAnswers).toEqual({ [firstBlankId]: 'geese', [secondBlankId]: 'valeys' });
  await expect(page.locator('.answer-review.is-correct')).toContainText('答对');
  await expect(page.locator('.answer-review.is-wrong')).toContainText('答错');
  await expect(page.locator('.answer-review.is-wrong')).toContainText('valeys');
  await expect(page.locator('.dictation-text')).toContainText('答对');
  await expect(page.locator('.dictation-text')).toContainText('答错');
  await page.getByRole('button', { name: '完成本轮', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: '本单元复盘完成' })).toBeVisible();
});

test('mobile dictation keeps touch playback reachable and confirms empty blanks before submit', async ({
  page,
}, testInfo) => {
  const fixture = makeSession();
  const mobileSessionId = 'session_round29_empty_confirmation';
  fixture.session.id = mobileSessionId;
  fixture.draft.sessionId = mobileSessionId;
  for (let index = 1; index <= 12; index++) {
    const id = `segment_round29_context_${index}`;
    fixture.exerciseVersion.segmentIds.push(id);
    fixture.segments.push({
      id,
      ordinal: index,
      clozeText: 'The morning sunlight reached the trail as the walkers passed.',
      timeStartMs: null,
      timeEndMs: null,
    });
  }
  let current = fixture;
  let submittedAnswers: Record<string, string> | null = null;
  let rejectDraftWrites = false;

  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/v1/settings', (route) =>
    route.fulfill({ json: { data: { preferences: { playbackRate: 1 } } } }),
  );
  await page.route(`**/api/v1/sessions/${mobileSessionId}`, (route) =>
    route.fulfill({ json: { data: current } }),
  );
  await page.route(`**/api/v1/sessions/${mobileSessionId}/draft`, async (route) => {
    if (rejectDraftWrites) return route.abort('failed');
    const input = route.request().postDataJSON() as { answersByBlank: Record<string, string> };
    current = {
      ...current,
      draft: {
        ...current.draft,
        version: current.draft.version + 1,
        answersByBlank: input.answersByBlank,
        updatedAt: new Date().toISOString(),
      },
    };
    await route.fulfill({ json: { data: current.draft } });
  });
  await page.route(`**/api/v1/sessions/${mobileSessionId}/submit`, async (route) => {
    const input = route.request().postDataJSON() as { answersByBlank: Record<string, string> };
    submittedAnswers = input.answersByBlank;
    current = {
      ...current,
      session: { ...current.session, status: 'completed', version: 2, completedAt: startedAt },
      attempts: [makeAttempt(input.answersByBlank)],
    };
    await route.fulfill({ json: { data: current } });
  });
  await page.route('**/api/v1/media/media_round29_keyboard', (route) =>
    route.fulfill({ status: 200, contentType: 'audio/wav', body: syntheticAudio() }),
  );

  await page.goto(`/sessions/${mobileSessionId}`);
  const player = page.locator('.unit-player');
  await expect(player).toHaveCSS('position', 'sticky');
  for (const label of ['快退 3 秒', '播放或继续', '快进 3 秒', '重听当前句'])
    await expect(page.getByRole('button', { name: label })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
  await expect
    .poll(() =>
      player.evaluate((node) => {
        const style = getComputedStyle(node);
        return Math.abs(node.getBoundingClientRect().top - Number.parseFloat(style.top)) < 2;
      }),
    )
    .toBe(true);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  await page.screenshot({
    path: testInfo.outputPath('practice-mobile.png'),
    animations: 'disabled',
  });

  rejectDraftWrites = true;
  await page.context().setOffline(true);
  await page.getByLabel('第 1 个空', { exact: true }).fill('temporary');
  await expect(page.locator('.practice-save-status')).toHaveText('离线暂存，恢复连接后同步');
  await page.context().setOffline(false);
  rejectDraftWrites = false;
  await page.getByLabel('第 1 个空', { exact: true }).fill('');
  await expect(page.locator('.practice-save-status')).toHaveText('草稿已自动保存');

  const submit = page.getByRole('button', { name: '提交本单元并订正', exact: true });
  await submit.click();
  const confirmation = page.getByRole('dialog', { name: '确认提交本单元' });
  await expect(confirmation).toContainText('还有 2 / 2 个空未填写，提交后将计为错空');
  await page.keyboard.press('Escape');
  await expect(confirmation).not.toBeVisible();
  expect(submittedAnswers).toBeNull();

  await submit.click();
  await confirmation.getByRole('button', { name: '仍要提交' }).click();
  await expect.poll(() => submittedAnswers).not.toBeNull();
  expect(submittedAnswers).toEqual({ [firstBlankId]: '', [secondBlankId]: '' });
});
