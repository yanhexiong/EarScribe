import { expect, test } from '@playwright/test';
import type { TaskDetail, TaskStatus, TaskSummary } from '@listening/contracts';
import { join } from 'node:path';
import { acceptStudioConfirmation } from './studio-controls';

const timestamp = '2026-11-27T08:00:00.000Z';

function fixture(id: string, status: TaskStatus, title: string): TaskSummary {
  return {
    id,
    type: 'source_import',
    status,
    stage: status,
    createdAt: timestamp,
    updatedAt: timestamp,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    historyCount: 0,
    inputSummary: { title, sourceItemId: 'sample-resource' },
    checkpointSummary: {},
  };
}

test('Studio groups queue status, opens and copies diagnostics, retries, cancels, and clears completed', async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('listening.locale', 'en');
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => localStorage.setItem('diagnostic-clipboard', text),
      },
      configurable: true,
    });
  });
  const startedAt = new Date(Date.now() - 13_000).toISOString();
  const running: TaskSummary = {
    ...fixture('running-job', 'running', 'Running sample'),
    runId: 'running-id',
    progress: {
      runId: 'running-id',
      startedAt,
      updatedAt: timestamp,
      currentStepKey: 'download',
      steps: [
        {
          key: 'download',
          label: 'Download source audio',
          status: 'running',
          startedAt,
          updatedAt: timestamp,
          detail: 'Receiving data',
          completedUnits: 250_000,
          totalUnits: 1_000_000,
          unit: 'bytes',
        },
      ],
    },
  };
  const queued = { ...fixture('queued-job', 'queued', 'Queued sample'), updatedAt: startedAt };
  const failed = {
    ...fixture('failed-job', 'failed', 'Failed sample'),
    error: 'Audio transfer failed',
  };
  const completed = fixture('completed-job', 'succeeded', 'Completed sample');
  let current = [completed, failed, queued, running];
  const detail: TaskDetail = {
    ...failed,
    input: { title: 'Failed sample' },
    checkpoints: {},
    history: [],
    events: [],
    failure: {
      code: 'E_DOWNLOAD',
      stage: 'Download source audio',
      message: 'Audio transfer failed.\nRemote server closed the connection.',
      cause: 'Connection reset',
      stderr: 'curl: interrupted',
      stack: 'at sourceImport:1:2',
      at: timestamp,
    },
  };
  await page.route('**/api/v1/**', (route) => route.fulfill({ json: { data: {} } }));
  await page.route('**/api/v1/materials', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/v1/jobs', (route) => route.fulfill({ json: { data: current } }));
  await page.route('**/api/v1/jobs/failed-job', (route) =>
    route.fulfill({
      json: {
        data: current.some((job) => job.id === failed.id && job.status === 'failed')
          ? detail
          : {
              ...detail,
              status: 'queued',
              stage: 'Waiting to retry',
              failure: undefined,
              error: undefined,
            },
      },
    }),
  );
  await page.route('**/api/v1/jobs/failed-job/retry', (route) => {
    const requeued = { ...failed, status: 'queued' as const, error: undefined };
    current = current.map((job) => (job.id === failed.id ? requeued : job));
    return route.fulfill({ json: { data: { ...detail, ...requeued, failure: undefined } } });
  });
  await page.route('**/api/v1/jobs/queued-job/stop', (route) => {
    const cancelled = { ...queued, status: 'cancelled' as const };
    current = current.map((job) => (job.id === queued.id ? cancelled : job));
    return route.fulfill({ json: { data: cancelled } });
  });
  await page.route('**/api/v1/jobs/completed', (route) => {
    current = current.filter((job) => job.status !== 'succeeded');
    return route.fulfill({ json: { data: { deleted: 1 } } });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/jobs');

  const groups = page.locator('.task-group-heading h2');
  await expect(groups).toHaveText(['Running', 'Queued', 'Failed', 'Completed']);
  const activeRow = page.locator('[data-task-id="running-job"]');
  await expect(activeRow.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
  await expect(activeRow.getByText('25%', { exact: true })).toBeVisible();
  await expect(activeRow.getByText(/Elapsed/)).toBeVisible();
  current = current.map((task) =>
    task.id === running.id && task.progress
      ? {
          ...task,
          progress: {
            ...task.progress,
            steps: task.progress.steps.map((step) => ({ ...step, completedUnits: 400_000 })),
          },
        }
      : task,
  );
  await expect(activeRow.getByText(/[1-9]\d* KB\/s/)).toBeVisible();

  const failedRow = page.locator('[data-task-id="failed-job"]');
  await expect(failedRow.locator('.task-current-error')).toHaveText('Audio transfer failed');
  await failedRow.getByRole('button', { name: 'View error details' }).click();
  const panel = failedRow.getByRole('region', { name: 'Error details' });
  await expect(panel.getByRole('heading')).toBeFocused();
  for (const field of [
    'E_DOWNLOAD',
    'Download source audio',
    'sample-resource',
    'Connection reset',
    'curl: interrupted',
    'at sourceImport:1:2',
  ])
    await expect(panel.getByText(field, { exact: field !== 'sample-resource' })).toBeVisible();
  await panel.getByRole('button', { name: 'Copy error details' }).click();
  await expect(panel.getByRole('status')).toHaveText('Error details copied');
  const copied = await page.evaluate(() => localStorage.getItem('diagnostic-clipboard'));
  expect(copied).toContain('Remote server closed the connection.');
  expect(copied).toContain('Process stderr: curl: interrupted');
  await expect(page.locator('.task-list')).not.toContainText(/\p{Script=Han}/u);

  const screenshots = process.env.LISTENING_PHASE14B_SCREENSHOTS;
  if (screenshots) {
    await page.getByRole('button', { name: /^Failed\s*1$/i }).click();
    await expect(panel).toBeVisible();
    await page.locator('.task-search input').click({ button: 'right' });
    await expect(page.getByRole('menu', { name: 'Context menu' })).toBeVisible();
    await page.screenshot({
      path: join(screenshots, 'phase14b-context-menu-task-error.png'),
    });
    await page.keyboard.press('Escape');
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    .toBe(true);
  if (screenshots) {
    await panel.evaluate((element) => window.scrollBy(0, element.getBoundingClientRect().top - 72));
    await page.screenshot({
      path: join(screenshots, 'phase14b-task-error-mobile.png'),
    });
  }
  await page.setViewportSize({ width: 320, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    .toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  if (screenshots) await page.getByRole('button', { name: /^All\s*4$/i }).click();

  await panel.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Queued', exact: true })).toContainText(
    'Failed sample',
  );
  await page
    .locator('[data-task-id="queued-job"]')
    .getByRole('button', { name: 'Stop task' })
    .click();
  await expect(page.getByRole('region', { name: 'Cancelled', exact: true })).toContainText(
    'Queued sample',
  );
  const clearButton = page.getByRole('button', { name: 'Clear completed' });
  await clearButton.click();
  await acceptStudioConfirmation(clearButton);
  await expect(page.locator('[data-task-id="completed-job"]')).toHaveCount(0);
  await expect(page.locator('[data-task-id="queued-job"]')).toBeVisible();
});
