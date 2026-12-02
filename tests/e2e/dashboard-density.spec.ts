import { expect, test } from '@playwright/test';

test('empty dashboard shows one onboarding card and a compact 2×2 study overview', async ({ page }) => {
  await page.route('**/api/v1/materials', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/v1/sessions', (route) => route.fulfill({ json: { data: [] } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const flow = page.getByRole('region', { name: '开始你的第一次听写' });
  await expect(flow.getByRole('listitem')).toHaveCount(3);
  await expect(flow.getByRole('link', { name: '添加第一份材料' })).toHaveAttribute('href', '/materials/import');
  await expect(flow.getByRole('link', { name: '浏览精选来源' })).toHaveAttribute('href', '/discover?tab=sources');
  await expect(page.getByRole('heading', { name: '今日练习焦点' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '最近材料与制作进度' })).toHaveCount(0);
  await expect(page.locator('.topbar .breadcrumb__title')).toBeHidden();

  const levelPanel = page.locator('.level-panel');
  await expect(levelPanel).toBeInViewport();
  const stats = page.getByRole('region', { name: '学习概况' });
  await expect(stats.locator('.stat-block')).toHaveCount(4);
  const positions = () => stats.locator('.stat-block').evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().top));
  expect(new Set(await positions()).size).toBe(2);
  await expect(page.getByText('待复习', { exact: true })).toHaveCount(1);

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    expect(new Set(await positions()).size).toBe(2);
    await expect(page.locator('.topbar .breadcrumb__title')).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test('populated dashboard resumes dictation and links to the current material stages', async ({ page }) => {
  const now = new Date().toISOString();
  const stages = [
    { id: 'published', title: 'Published lesson', stage: 'overview', hasReadyExercise: true },
    { id: 'unpublished', title: 'Exercise draft', stage: 'overview', hasReadyExercise: false },
    { id: 'needs-transcript', title: 'Transcript draft', stage: 'transcript', hasReadyExercise: false },
    { id: 'needs-cloze', title: 'A reviewed transcript', stage: 'cloze', hasReadyExercise: false },
  ];
  await page.route('**/api/v1/materials', (route) => route.fulfill({ json: {
    data: stages.map(({ id, title, stage, hasReadyExercise }) => ({
      id, title, source: 'manual', updatedAt: now, workflow: { stage, hasReadyExercise },
    })),
  } }));
  await page.route('**/api/v1/sessions', (route) => route.fulfill({ json: {
    data: [
      { session: { status: 'in_progress', id: 'practice-fixture', startedAt: now }, materialTitle: 'Published lesson', completedSegments: 1, totalSegments: 3 },
      { session: { status: 'completed', id: 'completed-fixture', startedAt: now, completedAt: now }, completedSegments: 3, totalSegments: 3 },
    ],
  } }));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '开始你的第一次听写' })).toHaveCount(0);
  const focus = page.getByRole('region', { name: '今日练习焦点' });
  await expect(focus.getByRole('link', { name: /继续听写/ })).toHaveAttribute('href', '/sessions/practice-fixture');
  await expect(focus.getByRole('progressbar', { name: '听写进度' })).toHaveAttribute('value', '1');
  const recent = page.getByRole('region', { name: '最近材料与制作进度' });
  await expect(recent.getByRole('link', { name: /Published lesson.*可直接听写/ })).toHaveAttribute('href', '/materials/published');
  await expect(recent.getByRole('link', { name: /Exercise draft.*待检查与发布/ })).toHaveAttribute('href', '/materials/unpublished');
  await expect(recent.getByRole('link', { name: /文稿待校对/ })).toHaveAttribute('href', '/materials/needs-transcript/edit?step=transcript');
  await expect(recent.getByRole('link', { name: /待生成挖空/ })).toHaveAttribute('href', '/materials/needs-cloze/edit?step=cloze');
  await expect(page.getByRole('list', { name: '最近七天提交的听写数量' }).getByRole('listitem').last()).toHaveAttribute('aria-label', /1 次$/);
});
