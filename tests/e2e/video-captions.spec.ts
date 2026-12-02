import { expect, test } from '@playwright/test';
import { openAcquisition } from './transcript-workspace-fixtures';
test('shows native Bilibili AI caption provenance and supports timed file attachment to an existing material', async ({
  page,
}, info) => {
  const url = 'https://www.bilibili.com/video/BV1AqaE6kES6';
  await page.route('**/api/v1/components/capabilities', (route) =>
    route.fulfill({ json: { data: [{ id: 'video-import', status: 'ready', dependencies: [] }] } }),
  );
  await page.route('**/api/v1/imports/detect', (route) =>
    route.fulfill({
      json: { data: { url, channel: 'bilibili', kind: 'video', ruleId: 'bilibili' } },
    }),
  );
  await page.route('**/api/v1/imports/video-captions', (route) =>
    route.fulfill({
      json: {
        data: {
          sourceUrl: 'https://www.bilibili.com/video/BV1AqaE6kES6',
          title: 'Video',
          extractor: 'BiliBili',
          extractorVersion: '2026.08.19',
          requestedLanguage: 'en',
          status: 'discovered',
          diagnostic: '发现所选语言的自动字幕轨道，导入时将下载并校验。',
          inventory: [
            {
              language: 'en',
              trackLanguage: 'ai-en',
              kind: 'automatic',
              bucket: 'subtitles',
              formats: ['srt'],
              usable: true,
            },
          ],
          selected: {
            language: 'en',
            trackLanguage: 'ai-en',
            kind: 'automatic',
            bucket: 'subtitles',
            format: 'srt',
          },
        },
      },
    }),
  );
  await page.goto('/discover?tab=url');
  await page.getByLabel('材料链接', { exact: true }).fill(url);
  await page.getByRole('button', { name: '检查视频字幕' }).click();
  await expect(page.getByRole('region', { name: '视频字幕检查' })).toContainText('ai-en');
  await expect(page.getByRole('region', { name: '视频字幕检查' })).toContainText('自动字幕');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    .toBe(true);
  await page.screenshot({
    path: info.outputPath('video-captions-mobile.png'),
    fullPage: true,
    animations: 'disabled',
  });
  const response = await page.request.post('/api/v1/materials/import', {
    multipart: { title: '补充原生字幕', text: 'Original text.' },
  });
  expect(response.ok()).toBeTruthy();
  const data = (await response.json()).data;
  await page.goto('/materials/' + data.materialId + '?step=transcript');
  await expect(
    page
      .getByRole('navigation', { name: '材料制作步骤' })
      .getByRole('button', { name: /文稿准备与校对/ }),
  ).toHaveAttribute('aria-current', 'step');
  await openAcquisition(page);
  await page.getByRole('button', { name: /^导入原文或字幕/ }).click();
  await expect(page.getByRole('dialog', { name: '导入原文或字幕', exact: true })).toBeVisible();
  await page.getByLabel('选择配套字幕或原文').setInputFiles({
    name: 'original.srt',
    mimeType: 'application/x-subrip',
    buffer: Buffer.from('1\n00:00:01,000 --> 00:00:03,000\nWe hear birds.\n'),
  });
  await page.getByRole('button', { name: '导入为新原文版本' }).click();
  await expect(page).toHaveURL(/\/edit\?.*revision=/);
  await expect(
    page
      .getByRole('navigation', { name: '材料制作步骤' })
      .getByRole('button', { name: /文稿准备与校对/ }),
  ).toHaveAttribute('aria-current', 'step');
  await expect(page.getByLabel('本句原文')).toHaveValue('We hear birds.');
});
