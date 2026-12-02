import { expect, test } from '@playwright/test';
import type { ClozeLevelView } from '@listening/contracts';

const view: ClozeLevelView = {
  level: 0.36,
  step: 4,
  basis: { sessions: 3, blanks: 30, updatedAt: '2026-10-31T09:00:00.000Z' },
  history: [
    {
      completedAt: '2026-10-29T09:00:00.000Z',
      sessionId: 'session_1',
      exerciseTitle: 'HomeView 节选',
      blanks: 10,
      miss: 0,
      levelBefore: 0.36,
      levelAfter: 0.44,
    },
    {
      completedAt: '2026-10-30T09:00:00.000Z',
      sessionId: 'session_2',
      exerciseTitle: '机箱评测',
      blanks: 2,
      miss: 0.5,
      levelBefore: 0.44,
      levelAfter: 0.44,
    },
    {
      completedAt: '2026-10-31T09:00:00.000Z',
      sessionId: 'session_3',
      exerciseTitle: '接口复测',
      blanks: 18,
      miss: 0.5,
      levelBefore: 0.44,
      levelAfter: 0.36,
    },
  ],
};

test('the dashboard shows the dictation level and how each session moved it', async ({ page }) => {
  await page.route('**/api/v1/learning/cloze-level', (route) =>
    route.fulfill({ json: { data: view, requestId: 'fixture' } }),
  );
  await page.goto('/');
  const panel = page.getByRole('region', { name: '听写难度' });
  await expect(panel.locator('.level-panel__step')).toHaveText('4/10');
  await expect(panel.getByRole('img')).toHaveAccessibleName('最近 3 次听写，难度从 4/10 到 4/10');
  await expect(panel).toContainText('最近 3 次听写，上次答对 50%');
  await panel.getByText('每次调整').click();
  const changes = panel.locator('.level-change');
  // Newest first; direction is spelled out, not only coloured.
  await expect(changes.nth(0)).toContainText('接口复测');
  await expect(changes.nth(0)).toContainText('放缓 5→4/10');
  await expect(changes.nth(1)).toContainText('空太少，不计');
  await expect(changes.nth(1)).toContainText('不变 仍 5/10');
  await expect(changes.nth(2)).toContainText('加难 4→5/10');
});

test('the level card waits while statistics are rebuilt and has a first-run message', async ({
  page,
}) => {
  let calls = 0;
  await page.route('**/api/v1/learning/cloze-level', (route) => {
    calls += 1;
    return route.fulfill({
      headers: { 'cache-control': 'no-store' },
      json:
        calls === 1
          ? {
              data: null,
              rebuilding: {
                name: 'statistics',
                message: '正在整理统计（40%）',
                progressPercent: 40,
                processed: 40,
                total: 100,
              },
              requestId: 'fixture',
            }
          : {
              data: {
                ...view,
                level: 0.3,
                step: 4,
                basis: { sessions: 0, blanks: 0, updatedAt: null },
                history: [],
              },
              requestId: 'fixture',
            },
    });
  });
  await page.goto('/');
  const panel = page.getByRole('region', { name: '听写难度' });
  await expect(panel).toContainText('正在整理练习记录');
  await expect(panel).toContainText('完成第一次听写后', { timeout: 8000 });
  await expect(panel.locator('.level-panel__step')).toHaveText('4/10');
});
