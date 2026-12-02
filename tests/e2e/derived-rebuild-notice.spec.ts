import { expect, test, type Page, type Route } from '@playwright/test';

/** The server answers 200 with no data while a read model rebuilds; see DerivedRebuildingEnvelope. */
function rebuilding(name: string) {
  return {
    data: null,
    rebuilding: {
      name,
      message: '正在整理历史记录（40%）',
      progressPercent: 40,
      processed: 40,
      total: 100,
    },
    requestId: 'derived-rebuild-test',
  };
}

/** Rebuilding is an expected state, so it must not show up as a failed request. */
function recordFailedApiResponses(page: Page): string[] {
  const failed: string[] = [];
  page.on('response', (response) => {
    if (response.url().includes('/api/') && response.status() >= 400)
      failed.push(response.status() + ' ' + response.url());
  });
  return failed;
}

test('dashboard shows rebuild progress instead of zero statistics and refreshes when ready', async ({
  page,
}) => {
  const failed = recordFailedApiResponses(page);
  let ready = false;
  await page.route('**/api/v1/stats**', (route) =>
    ready
      ? route.fulfill({
          json: {
            data: {
              learnerId: 'local',
              submittedBlankCount: 0,
              wrongBlankCount: 0,
              correctBlankCount: 0,
              unansweredBlankCount: 0,
              distinctErrorObservationCount: 0,
              independentSuccessCount: 0,
              dueReviewCount: 0,
              errorFormCounts: {},
              causeCounts: {},
              errorFormOpportunityCounts: {},
              from: null,
              to: null,
            },
            requestId: 'derived-rebuild-ready',
          },
        })
      : route.fulfill({ json: rebuilding('statistics') }),
  );
  await page.route('**/api/v1/materials**', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/v1/sessions**', (route) => route.fulfill({ json: { data: [] } }));

  await page.goto('/');
  const notice = page.getByRole('status').filter({ hasText: '正在整理历史记录（40%）' });
  await expect(notice).toBeVisible();
  await expect(notice.getByRole('link', { name: '查看处理任务' })).toHaveAttribute('href', '/jobs');
  await expect(page.getByLabel('学习概况')).toHaveCount(0);
  await expect(page.getByText('待复习', { exact: true })).toHaveCount(0);
  await expect(page.getByText('学习记录')).toBeVisible();

  ready = true;
  await expect(notice).toHaveCount(0, { timeout: 6000 });
  const statistics = page.getByRole('region', { name: '学习概况' });
  await expect(statistics.getByText('待复习', { exact: true })).toBeVisible();
  expect(failed).toEqual([]);
});

test('error page does not show an empty history while history projections rebuild', async ({
  page,
}) => {
  const failed = recordFailedApiResponses(page);
  let ready = false;
  const reply = (route: Route) =>
    route.fulfill({
      ...(ready ? { json: { data: [] } } : { json: rebuilding('history') }),
    });
  await page.route('**/api/v1/error-groups**', (route) => reply(route));
  await page.route('**/api/v1/errors**', (route) => reply(route));

  await page.goto('/errors');
  const notice = page.getByRole('status').filter({ hasText: '正在整理历史记录（40%）' });
  await expect(notice).toBeVisible();
  await expect(page.getByText('完成第一次听写后，这里会出现归纳')).toHaveCount(0);

  ready = true;
  await expect(notice).toHaveCount(0, { timeout: 6000 });
  await expect(page.getByText('完成第一次听写后，这里会出现归纳')).toBeVisible();
  expect(failed).toEqual([]);
});
