import { expect, test } from '@playwright/test';
import type { ErrorGroup } from '@listening/contracts';

test('phrase error groups render the Chinese label for the stored tag', async ({ page }) => {
  const group: ErrorGroup = {
    id: 'phase14e-phrase-mismatch',
    learnerId: 'local',
    kind: 'error_form',
    key: 'phrase_partial_mismatch',
    label: 'phrase partial mismatch',
    observationIds: ['example-error'],
    independentSuccessAttemptIds: [],
    repeatedContextSuccessAttemptIds: [],
    correctionIds: [],
    reviewObservationIds: [],
    successfulReviewAttemptIds: [],
    occurrenceCount: 1,
    independentSuccessCount: 0,
    firstObservedAt: '2026-12-03T01:00:00.000Z',
    lastObservedAt: '2026-12-03T01:00:00.000Z',
    contextKeys: ['example-context'],
    distinctContextCount: 1,
    statusCoverage: 'complete',
  };
  await page.addInitScript(() => localStorage.setItem('listening.locale', 'zh-CN'));
  await page.route('**/api/v1/error-groups', (route) => route.fulfill({ json: { data: [group] } }));
  await page.route('**/api/v1/errors', (route) => route.fulfill({ json: { data: [] } }));
  await page.goto('/errors');
  await page.getByRole('button', { name: /短语部分不符/ }).click();
  await expect(page.getByRole('heading', { name: '短语部分不符', exact: true })).toBeVisible();
});
