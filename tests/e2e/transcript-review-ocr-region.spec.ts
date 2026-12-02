import { expect, test } from '@playwright/test';
import { chooseStudioOption } from './studio-controls';
import { importReadyMaterial } from '../fixtures/ready-material';
import { openSentenceCandidates } from './review-actions';
import { mockReviewMedia } from './transcript-review-fixtures';

test('changing the OCR region clears its candidate and aborts an in-flight preview', async ({
  page,
}) => {
  const material = await importReadyMaterial(
    page,
    '字幕区域切换候选',
    'The original sentence.',
    false,
  );
  await mockReviewMedia(page, material.materialId);
  const requestedRegions: Array<{ top: number; bottom: number }> = [];
  const firstCandidate = 'Candidate from the double-line area.';
  let previewCount = 0;
  let startSecondRequest!: () => void;
  const secondRequestStarted = new Promise<void>((resolve) => {
    startSecondRequest = resolve;
  });
  let releaseSecondRoute!: () => void;
  const secondRouteGate = new Promise<void>((resolve) => {
    releaseSecondRoute = resolve;
  });

  await page.route(
    `**/api/v1/materials/${material.materialId}/subtitle-ocr/preview`,
    async (route) => {
      const body = route.request().postDataJSON();
      requestedRegions.push(body.region);
      previewCount += 1;
      const candidate = previewCount === 1 ? firstCandidate : 'Candidate from an aborted request.';
      const response = {
        data: {
          engine: 'local_bilingual',
          frames: body.timestampsMs.map((atMs: number) => ({
            atMs,
            cropUrl: null,
            lines: [{ text: candidate, confidence: 0.98, language: 'en', kept: true }],
          })),
          warnings: [],
        },
      };
      if (previewCount === 2) {
        startSecondRequest();
        await secondRouteGate;
        try {
          await route.fulfill({ json: response });
        } catch {
          return;
        }
        return;
      }
      await route.fulfill({ json: response });
    },
  );
  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&revision=${material.revisionId}`,
  );

  const dialog = await openSentenceCandidates(page);
  const runOcr = dialog.getByRole('button', { name: '识别本句画面', exact: true });
  const adopt = dialog.getByRole('button', { name: '采用字幕候选', exact: true });
  await runOcr.click();
  await expect(adopt).toBeVisible();
  await expect(dialog.getByLabel('候选文字差异')).toContainText(firstCandidate);

  const region = dialog.getByLabel('OCR字幕区域', { exact: true });
  await chooseStudioOption(region, 'bottom-single');
  await expect(adopt).toHaveCount(0);
  await expect(dialog.getByLabel('候选文字差异')).toHaveCount(0);

  const abortedPreview = page.waitForEvent('requestfailed', (request) =>
    request.url().includes('/subtitle-ocr/preview'),
  );
  await runOcr.click();
  await secondRequestStarted;
  try {
    await chooseStudioOption(region, 'full');
    const failedRequest = await abortedPreview;
    expect(failedRequest.failure()).toBeTruthy();
    expect(requestedRegions).toEqual([
      { top: 0.72, bottom: 1, left: 0, right: 1 },
      { top: 0.84, bottom: 1, left: 0, right: 1 },
    ]);
    await expect(runOcr).toBeEnabled();
    await expect(adopt).toHaveCount(0);
  } finally {
    releaseSecondRoute();
  }
});
