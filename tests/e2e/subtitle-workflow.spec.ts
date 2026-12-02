import { expect, test, type Locator, type Page } from '@playwright/test';
import type { TaskRecord } from '@listening/contracts';
import { parseTimecode } from '../../apps/web/src/lib/timecode';
import { openSentenceCandidates, reviewWorkspace } from './review-actions';
import { taskReadRoute, taskSummary } from './task-fixtures';
import { routeFeatureReadiness } from './model-settings-fixtures';

const first = 'We need to consider the price of';
const second = 'storage before we make a decision.';

function audio() {
  const bytes = Buffer.alloc(44 + 8000 * 90 * 2);
  bytes.write('RIFF', 0);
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

async function fixture(page: Page) {
  const text = first + ' ' + second;
  const importedResponse = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: '字幕式校对',
      format: 'text',
      text,
      audio: { name: 'subtitle.wav', mimeType: 'audio/wav', buffer: audio() },
    },
  });
  expect(importedResponse.ok()).toBeTruthy();
  const imported = (await importedResponse.json()).data;
  const response = await page.request.post(`/api/v1/materials/${imported.materialId}/revisions`, {
    data: {
      correctedText: text,
      transcriptKind: 'provided',
      status: 'needs_review',
      segments: [first, second].map((text, index) => ({
        text,
        textStartOffset: index ? first.length + 1 : 0,
        textEndOffset: index ? first.length + 1 + second.length : first.length,
        timeStartMs: index ? 65550 : 60123,
        timeEndMs: index ? 75456 : null,
        alignmentStatus: index ? 'manual' : 'needs_review',
      })),
    },
  });
  expect(response.ok()).toBeTruthy();
  const revision = (await response.json()).data;
  await routeFeatureReadiness(page, { speech: 'fixture-asr' });
  await page.goto(`/materials/${imported.materialId}/edit?step=transcript&revision=${revision.id}`);
  const workbench = page.getByRole('region', { name: '文稿校对工作区', exact: true });
  await expect(workbench.getByRole('button', { name: '播放音频', exact: true })).toBeEnabled({
    timeout: 20000,
  });
  return { materialId: imported.materialId as string, workbench };
}

async function drawRange(page: Page, workbench: Locator, from = 0.06, to = 0.23) {
  const values = async () => [
    await workbench.getByLabel('本句开始时间', { exact: true }).inputValue(),
    await workbench.getByLabel('本句结束时间', { exact: true }).inputValue(),
  ];
  const before = await values();
  const wave = workbench.getByRole('group', { name: '音频波形与字幕时间轴' });
  await workbench.getByRole('button', { name: '框选本句范围', exact: true }).click();
  await wave.scrollIntoViewIfNeeded();
  const box = (await wave.boundingBox())!;
  await page.mouse.move(box.x + box.width * from, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * to, box.y + box.height * 0.5, { steps: 10 });
  await page.mouse.up();
  await expect.poll(values).not.toEqual(before);
}

async function expectClozeBlocked(page: Page) {
  await expect(reviewWorkspace(page)).toBeVisible();
  const clozeStep = page
    .getByRole('navigation', { name: '材料制作步骤' })
    .getByRole('button', { name: /制作挖空练习/ });
  await expect(clozeStep).toBeDisabled();
  await expect(page.getByRole('group', { name: '逐词选择挖空' })).toBeHidden();
  await expect(page.getByRole('button', { name: '生成挖空预览', exact: true })).toBeHidden();
}

async function openAsrCandidates(page: Page) {
  const dialog = await openSentenceCandidates(page);
  const recognition = dialog.getByRole('region', { name: '语音模型识别', exact: true });
  return { dialog, recognition };
}

async function expectAsrRange(page: Page, expected: string) {
  const { dialog, recognition } = await openAsrCandidates(page);
  await expect(recognition.locator('.transcript-recognition__selected-range')).toContainText(
    expected,
  );
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
}

test('a known start stays visible and dragging the playhead does not change subtitle times', async ({
  page,
}) => {
  const { workbench } = await fixture(page);
  const wave = workbench.getByRole('group', { name: '音频波形与字幕时间轴' });
  const start = workbench.getByLabel('本句开始时间', { exact: true });
  const end = workbench.getByLabel('本句结束时间', { exact: true });
  await expect(start).toHaveValue('1:00.123');
  await expect(end).toHaveValue('');
  const marker = workbench.getByTestId('cue-start-marker');
  await expect(marker).toBeVisible();
  await expect(marker).toHaveAttribute('data-time-ms', '60123');
  await marker.scrollIntoViewIfNeeded();
  const markerBox = (await marker.boundingBox())!;
  const waveBox = (await wave.boundingBox())!;
  expect(markerBox.x).toBeGreaterThan(waveBox.x + 5);
  const cursor = workbench.getByRole('slider', { name: '播放头', exact: true });
  const before = Number(await cursor.getAttribute('aria-valuenow'));
  const box = (await cursor.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + waveBox.width * 0.08, box.y + 8, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(async () => Number(await cursor.getAttribute('aria-valuenow')))
    .toBeGreaterThan(before + 1500);
  await expect(start).toHaveValue('1:00.123');
  await expect(end).toHaveValue('');
  await expect(workbench.getByLabel('本句原文', { exact: true })).toHaveValue(first);
  await drawRange(page, workbench);
  await expect.poll(async () => parseTimecode(await end.inputValue())).not.toBeNull();
  expect(parseTimecode(await end.inputValue())!).toBeGreaterThan(
    parseTimecode(await start.inputValue())!,
  );
  await expectAsrRange(page, `${await start.inputValue()} → ${await end.inputValue()}`);
});

test('waveform timing undo restores the null end and ASR range, and redo restores the drawn range', async ({
  page,
}) => {
  const { workbench } = await fixture(page);
  const start = workbench.getByLabel('本句开始时间', { exact: true });
  const end = workbench.getByLabel('本句结束时间', { exact: true });
  const timeline = workbench.locator('.audio-alignment-editor');
  const undo = timeline.getByRole('button', { name: '撤销', exact: true });
  const redo = timeline.getByRole('button', { name: '重做', exact: true });

  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
  await drawRange(page, workbench);
  await expect.poll(() => end.inputValue()).not.toBe('');
  const drawnStart = await start.inputValue();
  const drawnEnd = await end.inputValue();
  expect(drawnStart).not.toBe('1:00.123');
  await expectAsrRange(page, `${drawnStart} → ${drawnEnd}`);
  await expect(undo).toBeEnabled();

  await workbench.focus();
  await page.keyboard.press('Control+z');
  await expect(start).toHaveValue('1:00.123');
  await expect(end).toHaveValue('');
  await expectAsrRange(page, '1:00.123 → 未设置结束');
  await expect(redo).toBeEnabled();

  await workbench.focus();
  await page.keyboard.press('Control+Shift+z');
  await expect(start).toHaveValue(drawnStart);
  await expect(end).toHaveValue(drawnEnd);
  await expectAsrRange(page, `${drawnStart} → ${drawnEnd}`);

  await workbench.focus();
  await page.keyboard.press('Control+z');
  await expect(start).toHaveValue('1:00.123');
  await expect(end).toHaveValue('');
  await workbench.focus();
  await page.keyboard.press('Control+y');
  await expect(start).toHaveValue(drawnStart);
  await expect(end).toHaveValue(drawnEnd);
});

test('resizing a waveform range is one undoable timing adjustment', async ({ page }) => {
  const { workbench } = await fixture(page);
  const wave = workbench.getByRole('group', { name: '音频波形与字幕时间轴' });
  const start = workbench.getByLabel('本句开始时间', { exact: true });
  const end = workbench.getByLabel('本句结束时间', { exact: true });

  await drawRange(page, workbench);
  const drawnStart = await start.inputValue();
  const drawnEnd = await end.inputValue();
  await expectAsrRange(page, `${drawnStart} → ${drawnEnd}`);
  const region = wave.locator('[part~="region"]').filter({ hasText: /^01 / });
  const rightHandle = region.locator('[part~="region-handle-right"]');
  const handleBox = (await rightHandle.boundingBox())!;
  const waveBox = (await wave.boundingBox())!;
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(waveBox.x + waveBox.width * 0.34, handleBox.y + handleBox.height / 2, {
    steps: 10,
  });
  await page.mouse.up();
  await expect
    .poll(async () => parseTimecode(await end.inputValue()))
    .toBeGreaterThan(parseTimecode(drawnEnd)!);
  const resizedEnd = await end.inputValue();
  await expect(start).toHaveValue(drawnStart);
  await expectAsrRange(page, `${drawnStart} → ${resizedEnd}`);

  await workbench.focus();
  await page.keyboard.press('Control+z');
  await expect(start).toHaveValue(drawnStart);
  await expect(end).toHaveValue(drawnEnd);
  await expectAsrRange(page, `${drawnStart} → ${drawnEnd}`);
  await workbench.focus();
  await page.keyboard.press('Control+y');
  await expect(start).toHaveValue(drawnStart);
  await expect(end).toHaveValue(resizedEnd);
});

test('workspace history combines text and waveform edits while transcript Ctrl+Z stays native', async ({
  page,
}) => {
  const { workbench } = await fixture(page);
  const start = workbench.getByLabel('本句开始时间', { exact: true });
  const end = workbench.getByLabel('本句结束时间', { exact: true });
  const transcript = workbench.getByLabel('本句原文', { exact: true });
  const timeline = workbench.locator('.audio-alignment-editor');
  const undo = timeline.getByRole('button', { name: '撤销', exact: true });
  const redo = timeline.getByRole('button', { name: '重做', exact: true });

  await drawRange(page, workbench);
  const firstStart = await start.inputValue();
  const firstEnd = await end.inputValue();
  await transcript.focus();
  // The compact editor may wrap the sentence; append at the document end.
  await transcript.press('Control+End');
  await page.keyboard.type('x');
  await expect(transcript).toHaveValue(first + 'x');
  await transcript.press('Control+z');
  await expect(transcript).toHaveValue(first);
  await expect(start).toHaveValue(firstStart);
  await expect(end).toHaveValue(firstEnd);

  await workbench.getByRole('button', { name: '移动播放头', exact: true }).click();
  await page.keyboard.press('Control+z');
  await expect(transcript).toHaveValue(first + 'x');
  await expect(start).toHaveValue(firstStart);
  await expect(end).toHaveValue(firstEnd);

  await page.keyboard.press('Control+z');
  await expect(transcript).toHaveValue(first);
  await expect(start).toHaveValue(firstStart);
  await expect(end).toHaveValue(firstEnd);

  await page.keyboard.press('Control+z');
  await expect(start).toHaveValue('1:00.123');
  await expect(end).toHaveValue('');
  await expect(redo).toBeEnabled();

  // Draw in empty waveform space, beyond the neighboring cue's existing region.
  await drawRange(page, workbench, 0.8, 0.95);
  const branchedStart = await start.inputValue();
  const branchedEnd = await end.inputValue();
  await expect(undo).toBeEnabled();
  await expect(redo).toBeDisabled();
  await page.keyboard.press('Control+y');
  await expect(start).toHaveValue(branchedStart);
  await expect(end).toHaveValue(branchedEnd);
});

test('undo restores an explicitly cleared cue after drawing a waveform range', async ({ page }) => {
  const { materialId, workbench } = await fixture(page);
  const start = workbench.getByLabel('本句开始时间', { exact: true });
  const end = workbench.getByLabel('本句结束时间', { exact: true });

  await workbench.locator('[data-row-id]').nth(1).click();
  await workbench.getByLabel('更多句子操作', { exact: true }).click();
  await workbench.getByRole('menuitem', { name: '清除时间', exact: true }).click();
  await expect(start).toHaveValue('');
  await expect(end).toHaveValue('');
  await expectAsrRange(page, '未设置开始 → 未设置结束');

  await drawRange(page, workbench);
  await expect.poll(() => start.inputValue()).not.toBe('');
  await expect.poll(() => end.inputValue()).not.toBe('');
  await workbench.focus();
  await page.keyboard.press('Control+z');
  await expect(start).toHaveValue('');
  await expect(end).toHaveValue('');
  await expectAsrRange(page, '未设置开始 → 未设置结束');

  await page.getByRole('button', { name: '保存原文草稿', exact: true }).click();
  await expect(page.locator('.notice').filter({ hasText: '原文草稿已保存' })).toBeVisible();
  const detail = (await (await page.request.get(`/api/v1/materials/${materialId}`)).json()).data;
  expect(detail.segments[1]).toMatchObject({
    timeStartMs: null,
    timeEndMs: null,
    timingCleared: true,
  });
});

test('the cloze stage stays blocked until transcript ranges match and the correction is saved', async ({
  page,
}) => {
  const { materialId, workbench } = await fixture(page);
  const steps = page.getByRole('navigation', { name: '材料制作步骤' });
  const transcriptStep = steps.getByRole('button', { name: /文稿准备与校对/ });
  const clozeStep = steps.getByRole('button', { name: /制作挖空练习/ });

  await expect(clozeStep).toBeDisabled();
  await expect(page).toHaveURL(/step=transcript/);
  await expect(transcriptStep).toHaveAttribute('aria-current', 'step');
  await expect(page.getByRole('region', { name: '文稿校对工作区' })).toBeVisible();

  await page.goto(`/materials/${materialId}/edit?step=cloze`);
  await expect(page).toHaveURL(/step=transcript/);
  await expectClozeBlocked(page);
  await expect(page).toHaveURL(/step=transcript/);
  await expect(transcriptStep).toHaveAttribute('aria-current', 'step');
  await expect(workbench.getByLabel('本句原文', { exact: true })).toHaveValue(first);

  const end = workbench.getByLabel('本句结束时间', { exact: true });
  await end.fill('1:05.550');
  await end.press('Enter');
  await page.getByRole('button', { name: '保存原文草稿', exact: true }).click();
  await expect(page.locator('.notice').filter({ hasText: '原文草稿已保存' })).toBeVisible();
  await workbench.getByRole('button', { name: '完成校对，进入挖空', exact: true }).click();
  const completion = page.getByRole('dialog', { name: '确认完成校对' });
  if (await completion.isVisible())
    await completion.getByRole('button', { name: '仍要进入挖空' }).click();
  await expect(page).toHaveURL(/step=cloze/);
  await expect(page.getByRole('tablist', { name: '挖空方式' })).toBeVisible();
  await expect(page.getByRole('tab', { name: '手动挖空', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: '自动 / AI 挖空', exact: true })).toBeVisible();
});

test('a text-only material cannot open manual or generated cloze authoring directly', async ({
  page,
}) => {
  const importedResponse = await page.request.post('/api/v1/materials/import', {
    multipart: { title: '缺少音频的挖空校验', format: 'text', text: first + '.' },
  });
  expect(importedResponse.ok()).toBeTruthy();
  const imported = (await importedResponse.json()).data as { materialId: string };

  await page.goto(`/materials/${imported.materialId}/edit?step=cloze`);
  await expect(page).toHaveURL(/step=transcript/);
  await expectClozeBlocked(page);
  await expect(page.locator('.transcript-preparation-settings')).toHaveCount(0);
});

test('merging removes the next cue and AI uses the shared minute-second range without conversion', async ({
  page,
}) => {
  const { materialId, workbench } = await fixture(page);
  const initialCandidates = await openAsrCandidates(page);
  await expect(
    initialCandidates.recognition.getByRole('button', {
      name: '用语音模型识别此范围',
      exact: true,
    }),
  ).toBeDisabled();
  await initialCandidates.dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await workbench.getByRole('button', { name: '合并下一句', exact: true }).click();
  await expect(workbench.locator('[data-row-id]')).toHaveCount(1);
  await expect(workbench.getByLabel('本句原文', { exact: true })).toHaveValue(first + ' ' + second);
  const start = workbench.getByLabel('本句开始时间', { exact: true });
  const end = workbench.getByLabel('本句结束时间', { exact: true });
  await expect(end).toHaveValue('1:15.456');
  await start.fill('1:99');
  await start.press('Tab');
  await expect(start).toHaveAttribute('aria-invalid', 'true');
  await start.focus();
  await start.press('Escape');
  await expect(start).toHaveValue('1:00.123');
  await start.fill('1:01.800');
  await start.press('Enter');
  let body: Record<string, unknown> | undefined;
  await page.route(`**/api/v1/materials/${materialId}/transcription-preview`, async (route) => {
    body = route.request().postDataJSON();
    await route.fulfill({ json: { data: { jobId: 'subtitle-asr' } } });
  });
  const corrected = 'We need to consider the price of storage before making a decision.';
  const task: TaskRecord = {
    id: 'subtitle-asr',
    type: 'transcribe_excerpt',
    status: 'succeeded',
    stage: '识别完成',
    input: { materialId },
    output: { text: corrected },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    checkpoints: {},
    history: [],
    events: [],
  };
  await page.route(taskReadRoute('subtitle-asr'), (route) => {
    const isSummary = new URL(route.request().url()).searchParams.get('view') === 'summary';
    return route.fulfill({ json: { data: isSummary ? taskSummary(task) : task } });
  });
  const candidates = await openAsrCandidates(page);
  const recognition = candidates.recognition;
  await expect(recognition.locator('.transcript-recognition__selected-range')).toContainText(
    '1:01.800 → 1:15.456',
  );
  await recognition.getByRole('button', { name: '用语音模型识别此范围', exact: true }).click();
  await expect(recognition.getByLabel('识别结果')).toHaveValue(corrected);
  expect(body).toMatchObject({ startMs: 61800, endMs: 75456 });
  expect(body!.segmentIds).toHaveLength(2);
  await recognition.getByRole('button', { name: '采用识别文字', exact: true }).click();
  await expect(workbench.getByLabel('本句原文', { exact: true })).toHaveValue(corrected);
});

test('clearing the next cue keeps its text and remains cleared after saving and reloading', async ({
  page,
}) => {
  const { materialId, workbench } = await fixture(page);
  await workbench.locator('[data-row-id]').nth(1).click();
  await workbench.getByLabel('更多句子操作', { exact: true }).click();
  await workbench.getByRole('menuitem', { name: '清除时间', exact: true }).click();
  await expect(workbench.getByLabel('本句开始时间', { exact: true })).toHaveValue('');
  await expect(workbench.getByLabel('本句结束时间', { exact: true })).toHaveValue('');
  await expect(workbench.getByLabel('本句原文', { exact: true })).toHaveValue(second);
  await page.getByRole('button', { name: '保存原文草稿', exact: true }).click();
  await expect(page.locator('.notice').filter({ hasText: '原文草稿已保存' })).toBeVisible();
  await page.reload();
  await workbench.locator('[data-row-id]').nth(1).click();
  await expect(workbench.getByLabel('本句开始时间', { exact: true })).toHaveValue('');
  await expect(workbench.getByLabel('本句结束时间', { exact: true })).toHaveValue('');
  const detail = (await (await page.request.get(`/api/v1/materials/${materialId}`)).json()).data;
  expect(detail.segments[1]).toMatchObject({
    text: second,
    timeStartMs: null,
    timeEndMs: null,
    timingCleared: true,
    excludedFromExercises: false,
  });
  expect(detail.material.mediaId).toBeTruthy();
});
