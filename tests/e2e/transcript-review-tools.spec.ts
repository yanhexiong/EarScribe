import { expect, test } from '@playwright/test';
import { importReadyMaterial, fixtureWav } from '../fixtures/ready-material';
import { reviewWorkspace } from './review-actions';
import { routeFeatureReadiness } from './model-settings-fixtures';

for (const focused of [false, true]) {
  test(`local alignment remains available without a speech provider (${focused ? 'focused' : 'regular'} review)`, async ({
    page,
  }) => {
    const material = await importReadyMaterial(
      page,
      '本地对齐入口',
      'The children read their books.',
      false,
    );
    await routeFeatureReadiness(page, { speech: false });
    let request: Record<string, unknown> | null = null;
    await page.route(`**/api/v1/materials/${material.materialId}/align`, async (route) => {
      request = route.request().postDataJSON();
      await route.fulfill({ json: { data: { jobId: 'local-alignment-test-task' } } });
    });
    await page.goto(
      `/materials/${material.materialId}/edit?step=transcript${focused ? '&review=alignment' : ''}`,
    );
    const workspace = reviewWorkspace(page);
    await workspace.getByRole('button', { name: '处理设置', exact: true }).click();
    const local = page.getByRole('dialog', { name: '处理设置', exact: true });
    await expect(local).toBeVisible();
    await expect(local.getByRole('button', { name: '按已有原文对齐音频' })).toBeEnabled();
    await expect(page.getByText('获取文稿', { exact: true }).first()).toBeVisible();
    await local.getByRole('button', { name: '按已有原文对齐音频', exact: true }).click();
    await expect
      .poll(() => request)
      .toMatchObject({ materialRevisionId: material.revisionId, transcribe: false });
    await expect(
      page.getByText('本地音频对齐任务已加入材料任务列表，可以离开本页。'),
    ).toBeVisible();
  });
}

test('review counts sentences once, jumps directly to correction and keeps the workspace compact', async ({
  page,
}) => {
  const imported = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: '缺失时间定位',
      format: 'text',
      text: 'The children read their books.\n\nThey listened carefully.',
      audio: { name: 'review.wav', mimeType: 'audio/wav', buffer: fixtureWav() },
    },
  });
  expect(imported.ok()).toBeTruthy();
  const { materialId } = (await imported.json()).data;
  await page.goto(`/materials/${materialId}/edit?step=transcript`);
  const workspace = reviewWorkspace(page);
  const sentenceTable = workspace.getByRole('region', { name: '文稿句子表', exact: true });
  await expect(sentenceTable).toBeVisible();
  await expect(
    sentenceTable.getByRole('group', { name: '筛选文稿句子' }).getByRole('button', {
      name: /有问题/,
    }),
  ).toContainText('2');
  await expect(
    workspace.getByRole('button', { name: '完成校对，进入挖空', exact: true }),
  ).toBeDisabled();
  await expect(page.locator('.transcript-preparation-settings')).toHaveCount(0);
  await expect(sentenceTable.locator('[data-row-id]')).toHaveCount(2);
  const secondRow = sentenceTable.locator('[data-row-id]').nth(1);
  await secondRow.click();
  await expect(secondRow).toHaveAttribute('aria-selected', 'true');
  await expect(workspace.getByLabel('本句原文', { exact: true })).toHaveValue(
    'They listened carefully.',
  );
  await expect(workspace).toBeInViewport();
  await page.screenshot({ path: '/tmp/listening-review-workspace-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: '/tmp/listening-review-workspace-mobile.png', fullPage: true });
});

test('an audio-only material cannot silently turn a local alignment request into AI transcription', async ({
  page,
}) => {
  const imported = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: '待补充原文',
      audio: { name: 'review.wav', mimeType: 'audio/wav', buffer: fixtureWav() },
    },
  });
  expect(imported.ok()).toBeTruthy();
  const { materialId } = (await imported.json()).data;
  await page.goto(`/materials/${materialId}/edit?step=transcript`);
  await expect(page.locator('.transcript-acquisition')).toBeVisible();
  await expect(page.getByRole('radio', { name: /导入已有原文或字幕文件/ })).toBeVisible();
  await expect(page.locator('.transcript-preparation-settings')).toHaveCount(0);
  await expect(page.locator('.transcript-review-workspace')).toHaveCount(0);
});

test('the alignment action exposes a missing media tool and keeps the DTW fallback usable', async ({
  page,
}) => {
  const material = await importReadyMaterial(
    page,
    '对齐依赖测试',
    'The children read their books.',
    false,
  );
  let mediaReady = false;
  await page.route('**/api/v1/components/capabilities', (route) => {
    const status = mediaReady ? 'ready' : 'missing';
    return route.fulfill({
      json: {
        data: [
          {
            id: 'local-media',
            title: '本地媒体处理',
            status,
            dependencies: [
              { id: 'ffmpeg', title: 'FFmpeg / FFprobe', componentId: 'ffmpeg', status },
            ],
            settingsPath: '/settings#components',
          },
          {
            id: 'english-ctc',
            title: '英文 CTC 对齐',
            status: 'missing',
            dependencies: [
              {
                id: 'english-ctc',
                title: '英文 CTC 模型',
                componentId: 'english-ctc',
                status: 'missing',
              },
            ],
            settingsPath: '/settings#components',
          },
        ],
      },
    });
  });
  await page.route('**/api/v1/settings', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({
      response,
      json: {
        ...body,
        data: { ...body.data, runtime: { ...body.data.runtime, localAlignmentAvailable: true } },
      },
    });
  });
  let requested = 0;
  await page.route(`**/api/v1/materials/${material.materialId}/align`, (route) => {
    requested++;
    return route.fulfill({ json: { data: { jobId: 'alignment-gate-fixture' } } });
  });

  await page.goto(`/materials/${material.materialId}/edit?step=transcript`);
  await reviewWorkspace(page).getByRole('button', { name: '处理设置', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '处理设置', exact: true });
  const button = dialog.getByRole('button', { name: '按已有原文对齐音频' });
  const requirements = dialog.getByRole('group', { name: '音频对齐要求' });
  await expect(requirements.getByRole('link', { name: '安装媒体处理工具' })).toBeVisible();
  await expect(button).toBeEnabled();
  await button.click();
  await expect(requirements).toBeFocused();
  expect(requested).toBe(0);

  mediaReady = true;
  await requirements.getByRole('button', { name: '刷新状态' }).click();
  await expect(requirements.getByText('英文 CTC 暂不可用，自动对齐可以使用 DTW。')).toBeVisible();
  await button.click();
  await expect.poll(() => requested).toBe(1);
});
