import { expect, test } from '@playwright/test';

test('mobile shell shows five reachable destinations without topbar overflow', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/v1/stats', (route) =>
    route.fulfill({
      json: {
        data: {
          learnerId: 'local',
          submittedBlankCount: 0,
          wrongBlankCount: 0,
          correctBlankCount: 0,
          unansweredBlankCount: 0,
          distinctErrorObservationCount: 0,
          independentSuccessCount: 0,
          dueReviewCount: 28,
          errorFormCounts: {},
          causeCounts: {},
          errorFormOpportunityCounts: {},
          from: null,
          to: null,
        },
        requestId: 'mobile-shell',
      },
    }),
  );
  await page.goto('/');

  const nav = page.getByRole('navigation', { name: '常用页面' });
  await expect(nav).toBeVisible();
  await expect(nav.getByRole('link')).toHaveCount(5);
  await expect(nav.getByRole('link', { name: '复习，28 项到期' })).toBeVisible();
  await expect(page.locator('.api-settings-link')).toBeHidden();
  await expect(page.locator('.avatar')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    .toBe(true);

  const drawer = page.locator('.sidebar');
  await expect(drawer).toBeHidden();
  await page.getByRole('button', { name: '打开导航' }).click();
  await expect(drawer.getByRole('navigation', { name: '学习导航' })).toBeVisible();
  await drawer.getByRole('button', { name: '关闭导航' }).click();
  await expect(drawer).toBeHidden();

  await nav.getByRole('link', { name: '合集' }).click();
  await expect(page).toHaveURL(/\/collections$/);
  await expect(page.getByRole('heading', { name: '合集', exact: true })).toBeVisible();
});
