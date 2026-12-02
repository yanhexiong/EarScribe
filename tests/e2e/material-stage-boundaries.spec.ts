import { expect, test, type Page } from '@playwright/test';
import { importReadyMaterial } from '../fixtures/ready-material';

const text = 'The children carried bright books beside the river.';
const steps = (page: Page) => page.getByRole('navigation', { name: '材料制作步骤' });
const finish = (page: Page) =>
  page.getByRole('button', { name: '完成校对，进入挖空', exact: true }).first();

async function fixture(page: Page) {
  const imported = await importReadyMaterial(page, '阶段职责边界', text, false);
  await page.goto(
    `/materials/${imported.materialId}/edit?step=transcript&revision=${imported.revisionId}`,
  );
  return imported;
}
async function expectTranscriptOnly(page: Page) {
  await expect(page).toHaveURL(/step=transcript/);
  await expect(steps(page).getByRole('button', { name: /文稿准备与校对/ })).toHaveAttribute(
    'aria-current',
    'step',
  );
  await expect(steps(page).getByRole('button', { name: /制作挖空练习/ })).toBeDisabled();
  await expect(page.getByRole('region', { name: '挖空工作区', exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: '已校对文稿', exact: true })).toHaveCount(0);
}
async function expectClozeOnly(page: Page) {
  await expect(page).toHaveURL(/step=cloze/);
  await expect(steps(page).getByRole('button', { name: /制作挖空练习/ })).toHaveAttribute(
    'aria-current',
    'step',
  );
  await expect(page.getByRole('region', { name: '已校对文稿', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '文稿校对工作区', exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: '音文对齐工作台', exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: '文稿校对进度', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('本句原文', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('本句开始时间', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '按规则清洗与切分', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '发布这份听写练习', exact: true })).toHaveCount(0);
}

test('complete imported timestamps and saving a draft do not bypass explicit stage-one confirmation', async ({
  page,
}) => {
  const { materialId, revisionId } = await fixture(page);
  await expectTranscriptOnly(page);
  await expect(steps(page).getByRole('button', { name: /总览与微调/ })).toBeDisabled();
  await page.getByRole('button', { name: '保存原文草稿', exact: true }).click();
  await expect(page.getByText('原文草稿已保存。', { exact: true })).toBeVisible();
  await expectTranscriptOnly(page);
  for (const path of [
    `/materials/${materialId}/edit?step=cloze&revision=${revisionId}`,
    `/materials/${materialId}?step=cloze`,
    `/materials/${materialId}?step=overview`,
  ]) {
    await page.goto(path);
    await expectTranscriptOnly(page);
  }
  await finish(page).click();
  await expectClozeOnly(page);
  const detail = (await (await page.request.get(`/api/v1/materials/${materialId}`)).json()).data;
  expect(detail.revision.status).toBe('ready');
  await page.reload();
  await expectClozeOnly(page);
});

test('missing timing is repaired only in stage one and a failed confirmation cannot enter stage two', async ({
  page,
}) => {
  await fixture(page);
  const current = page.getByRole('region', { name: '文稿校对工作区', exact: true });
  await current.getByLabel('更多句子操作', { exact: true }).click();
  await current.getByRole('menuitem', { name: '清除时间', exact: true }).click();
  await expect(finish(page)).toBeDisabled();
  await expectTranscriptOnly(page);
  await current.getByLabel('本句开始时间', { exact: true }).fill('0');
  await current.getByLabel('本句开始时间', { exact: true }).press('Enter');
  await current.getByLabel('本句结束时间', { exact: true }).fill('0:08');
  await current.getByLabel('本句结束时间', { exact: true }).press('Enter');
  await page.route('**/api/v1/revisions/*/publish', (route) =>
    route.fulfill({ status: 503, json: { error: { message: '模拟校对提交失败' } } }),
  );
  await finish(page).click();
  await expect(page.getByText('模拟校对提交失败', { exact: true })).toBeVisible();
  await expectTranscriptOnly(page);
  await page.unroute('**/api/v1/revisions/*/publish');
  await finish(page).click();
  await expectClozeOnly(page);
});

test('cloze is read-only for transcript data; returning to repair re-locks later stages and preserves the blanks', async ({
  page,
}) => {
  const { materialId } = await fixture(page);
  await finish(page).click();
  await expectClozeOnly(page);
  const picker = page.getByRole('group', { name: '逐词选择挖空' });
  await picker.getByRole('button', { name: 'books', exact: true }).click();
  await page.getByRole('button', { name: /所选词分别挖空/ }).click();
  await page.getByRole('button', { name: '保存为练习草稿', exact: true }).click();
  await expect(page.getByRole('region', { name: '挖空预览', exact: true })).toBeVisible();
  const exerciseId = new URL(page.url()).searchParams.get('exercise')!;
  await page.getByRole('button', { name: '手动调整挖空', exact: true }).click();
  await page.getByRole('button', { name: '返回第一阶段修改文稿', exact: true }).click();
  const input = page.getByLabel('本句原文', { exact: true });
  await input.fill('The children carried bright books beside the quiet river.');
  await expectTranscriptOnly(page);
  await page.getByRole('button', { name: '保存原文草稿', exact: true }).click();
  await expect(page.getByText(/原文草稿已保存/)).toBeVisible();
  await page.goto(`/materials/${materialId}/edit?exercise=${exerciseId}&step=cloze`);
  await expectTranscriptOnly(page);
  const library = (await (await page.request.get('/api/v1/materials')).json()).data;
  expect(library.find((item: { id: string }) => item.id === materialId).workflow.stage).toBe(
    'transcript',
  );
  await finish(page).click();
  await expectClozeOnly(page);
  await expect(picker.getByRole('button', { name: 'books', exact: true })).toBeDisabled();
  await expect(page.getByRole('region', { name: '已校对文稿' })).toContainText('quiet river');
  await steps(page)
    .getByRole('button', { name: /总览与微调/ })
    .click();
  await expect(page.getByRole('region', { name: '生成学习材料', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '生成学习材料', exact: true }).click();
  await expect(page.getByRole('button', { name: '开始听写', exact: true })).toBeVisible();
  const published = (await (await page.request.get(`/api/v1/exercises/${exerciseId}`)).json()).data;
  await page.getByRole('link', { name: '编辑文稿', exact: true }).click();
  await page
    .getByLabel('本句原文', { exact: true })
    .fill('The children carried bright books beside another quiet river.');
  await page.getByRole('button', { name: '保存原文草稿', exact: true }).click();
  await expect(page.getByText(/原文草稿已保存/)).toBeVisible();
  await expectTranscriptOnly(page);
  expect(new URL(page.url()).searchParams.get('exercise')).not.toBe(exerciseId);
  const original = (await (await page.request.get(`/api/v1/exercises/${exerciseId}`)).json()).data;
  expect(original.exerciseVersion.status).toBe('ready');
  expect(original.segments).toEqual(published.segments);
  const repairUrl = page.url();
  await page.getByRole('link', { name: '查看已发布版本', exact: true }).click();
  await page.getByRole('button', { name: '预览原文与时间', exact: true }).click();
  const sourcePreview = page.getByRole('dialog', { name: '原文与时间预览', exact: true });
  await expect(sourcePreview).toContainText('quiet river');
  await expect(sourcePreview).not.toContainText('another quiet river');
  await page.goto(repairUrl);
  await expectTranscriptOnly(page);
  await finish(page).click();
  await expectClozeOnly(page);
  await expect(page.getByRole('region', { name: '已校对文稿' })).toContainText(
    'another quiet river',
  );
});

test('API rejects draft transcripts even with correct timing and leaves transcription to stage one', async ({
  page,
}) => {
  const { materialId, revisionId } = await fixture(page);
  const detail = (await (await page.request.get(`/api/v1/materials/${materialId}`)).json()).data;
  const segmentId = detail.segments[0].id;
  const input = {
    materialId,
    materialRevisionId: revisionId,
    title: '不能提前挖空',
    segmentIds: [segmentId],
    blanks: [{ segmentId, startOffset: 4, endOffset: 12 }],
  };
  expect((await page.request.post('/api/v1/exercises', { data: input })).status()).toBe(400);
  expect(
    (
      await page.request.post(`/api/v1/materials/${materialId}/generate`, {
        data: { transcribe: false },
      })
    ).status(),
  ).toBe(400);
  expect(
    (
      await page.request.post(`/api/v1/materials/${materialId}/generate`, {
        data: { transcribe: true },
      })
    ).status(),
  ).toBe(400);
  await finish(page).click();
  await expectClozeOnly(page);
  expect((await page.request.post('/api/v1/exercises', { data: input })).ok()).toBeTruthy();
});

test('the read-only cloze player follows sentences without exposing correction tools', async ({
  page,
}) => {
  const second = 'They crossed the bridge after lunch.';
  const imported = await importReadyMaterial(page, '已校对文稿试听', text + '\n\n' + second);
  await page.goto(`/materials/${imported.materialId}/edit?step=cloze`);
  await expectClozeOnly(page);
  const audio = page.getByLabel('挖空试听播放器');
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).readyState))
    .toBeGreaterThan(0);
  await audio.evaluate(async (element) => {
    const player = element as HTMLAudioElement;
    player.currentTime = 3.8;
    await player.play();
  });
  await expect(page.getByRole('group', { name: '逐词选择挖空' })).toContainText(second);
  expect(await audio.evaluate((element) => (element as HTMLAudioElement).paused)).toBe(false);
  await audio.evaluate((element) => (element as HTMLAudioElement).pause());
  await page.screenshot({
    path: '/tmp/listening-stage-two-readonly-desktop.png',
    fullPage: true,
    animations: 'disabled',
  });
  await page.setViewportSize({ width: 390, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({
    path: '/tmp/listening-stage-two-readonly-mobile.png',
    fullPage: true,
    animations: 'disabled',
  });
  const oldPlayer = await audio.elementHandle();
  await audio.evaluate(async (element) => {
    await (element as HTMLAudioElement).play();
  });
  await page.getByRole('button', { name: '返回第一阶段修改文稿', exact: true }).click();
  await expect(page).toHaveURL(/step=transcript/);
  await expect
    .poll(() => oldPlayer!.evaluate((element) => (element as HTMLAudioElement).paused))
    .toBe(true);
});
