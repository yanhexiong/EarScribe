import { expect, type Locator, type Page } from '@playwright/test';
import type {
  DailyPlanSettings,
  DailyPlanView,
  SessionDetail,
  ShortcutOverrides,
} from '@listening/contracts';
import { importReadyMaterial } from '../fixtures/ready-material';
import { mockReviewMedia } from './transcript-review-fixtures';
import {
  apiData,
  completeReview,
  dueReviews,
  englishUi,
  phase14dScreenshot,
  readyExercise,
  startDictation,
  studyMorning,
  submitDictation,
  test,
} from './phase14d-study-fixtures';

test.use({ timezoneId: 'Asia/Shanghai', deviceScaleFactor: 1 });

const todayPlan = '/api/v1/daily-plan/today';
const planSettings = '/api/v1/daily-plan/settings';
const shortcutsPath = '/api/v1/settings/shortcuts';

async function setEnglish(page: Page) {
  await page.addInitScript(() => localStorage.setItem('listening.locale', 'en'));
}

async function expectNoOverflow(page: Page, dialog: Locator, width: number) {
  await page.setViewportSize({ width, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  await expect
    .poll(() =>
      dialog.evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        return (
          bounds.left >= 0 && bounds.right <= innerWidth && node.scrollWidth <= node.clientWidth
        );
      }),
    )
    .toBe(true);
}

test('December 2 date opens a keyboard calendar and reads each day from SQLite', async ({
  page,
  studyServer,
}) => {
  await expect
    .poll(
      async () => {
        const response = await page.request.get('/api/v1/error-groups');
        return Array.isArray((await response.json()).data);
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  await studyServer.setTime('2026-12-01T01:30:00.000Z');
  const previous = await readyExercise(page, 'Fog over the harbor');
  await submitDictation(page, await startDictation(page, previous.exerciseVersionId), [
    'light',
    'bridge',
  ]);

  await studyServer.setTime(studyMorning);
  const current = await readyExercise(page, 'A wooden bridge at dawn');
  const plan = await apiData<DailyPlanView>(await page.request.get(todayPlan));
  expect(plan.tasks.some((task) => task.exerciseVersionId === current.exerciseVersionId)).toBe(
    true,
  );
  const session = await startDictation(page, current.exerciseVersionId);
  await submitDictation(page, session, ['light', 'road']);
  await studyServer.setTime('2026-12-02T01:35:00.000Z');
  const review = (await dueReviews(page)).find((item) => item.materialId === current.materialId);
  expect(review).toBeDefined();
  await completeReview(page, review!, 'bridge');

  await studyServer.setTime('2026-12-03T01:30:00.000Z');
  const upcoming = await readyExercise(page, 'The next listening unit');
  const nextPlan = await apiData<DailyPlanView>(await page.request.get(todayPlan));
  expect(nextPlan.tasks.some((task) => task.exerciseVersionId === upcoming.exerciseVersionId)).toBe(
    true,
  );
  await studyServer.setTime('2026-12-02T01:36:00.000Z');

  await page.clock.setFixedTime(new Date(studyMorning));
  await page.goto('/');
  const date = page.getByRole('button', { name: /12月2日星期三/ });
  await expect(date).toHaveAttribute('aria-expanded', 'false');
  await date.click();
  const calendar = page.getByRole('dialog', { name: '学习日历' });
  const daily = calendar.getByRole('region', { name: '当天学习记录' });
  await expect(calendar).toBeVisible();
  const december2 = calendar.getByRole('button', { name: /12月2日星期三/ });
  const december1 = calendar.getByRole('button', { name: /12月1日星期二/ });
  await expect(december2).toHaveAccessibleDescription(/1 次听写/);
  await expect(december1).toHaveAccessibleDescription(/1 次听写/);
  await expect(daily.getByRole('heading', { name: '听写', exact: true })).toBeVisible();
  await expect(daily.getByRole('heading', { name: '复习', exact: true })).toBeVisible();
  await expect(daily.getByRole('heading', { name: '错误记录' })).toBeVisible();
  await expect(daily.getByRole('heading', { name: '掌握记录' })).toBeVisible();
  await expect(daily.getByRole('heading', { name: '计划任务' })).toBeVisible();
  await expect(daily).toContainText('50%');
  await expect(daily).toContainText('A wooden bridge at dawn');
  await expect(daily.getByRole('link', { name: '查看听写' }).first()).toHaveAttribute(
    'href',
    `/sessions/${session.session.id}`,
  );
  await phase14dScreenshot(page, 'calendar-daily-activity');

  await december2.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(december1).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(daily).toContainText('Fog over the harbor');
  await expect(daily).toContainText('100%');
  const december3 = calendar.getByRole('button', { name: /12月3日星期四/ });
  await expect(december3).not.toHaveAttribute('aria-describedby', /./);
  await december3.click();
  await expect(daily).toContainText('The next listening unit');
  await calendar.getByRole('button', { name: /12月4日星期五/ }).click();
  await expect(daily).toContainText('这一天还没有学习记录。');
  await calendar.getByRole('button', { name: '上个月' }).click();
  await expect(calendar.getByRole('heading', { name: '2026年11月', exact: true })).toBeVisible();
  await calendar.getByRole('button', { name: '下个月' }).click();
  await expect(calendar.getByRole('heading', { name: '2026年12月', exact: true })).toBeVisible();
  await calendar.getByRole('button', { name: '今天' }).click();
  await expect(daily).toContainText('A wooden bridge at dawn');
  await page.keyboard.press('Escape');
  await expect(calendar).toBeHidden();
  await expect(date).toBeFocused();
  await date.press('Enter');
  await expect(calendar).toBeVisible();
  await page.keyboard.press('Escape');

  await setEnglish(page);
  for (const palette of ['pine', 'slate', 'sand', 'indigo', 'graphite', 'midnight']) {
    await page.evaluate((value) => localStorage.setItem('listening.theme.palette', value), palette);
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-palette', palette);
    await page.getByRole('button', { name: /Study calendar.*Wednesday, December 2/ }).click();
    const localizedCalendar = page.getByRole('dialog', { name: 'Study calendar' });
    await expect(localizedCalendar.getByRole('region', { name: 'Day activity' })).toContainText(
      'A wooden bridge at dawn',
    );
    await englishUi(page);
    if (palette === 'midnight') {
      await expectNoOverflow(page, localizedCalendar, 320);
      await expectNoOverflow(page, localizedCalendar, 390);
      await phase14dScreenshot(page, 'mobile-390');
      await localizedCalendar.getByRole('link', { name: 'View dictation' }).first().click();
      await expect(page).toHaveURL(new RegExp(`/sessions/${session.session.id}$`));
    }
  }
});

test('initial plan GET is idempotent and workload rebalances pending tasks across local midnight', async ({
  page,
  context,
  studyServer,
}) => {
  const reviewSource = await readyExercise(page, 'Review from the riverside');
  await submitDictation(page, await startDictation(page, reviewSource.exerciseVersionId), [
    'dark',
    'road',
  ]);
  expect(await dueReviews(page)).toHaveLength(2);
  await readyExercise(page, 'The first new listening unit');
  await readyExercise(page, 'The second new listening unit');
  await readyExercise(page, 'The third new listening unit');

  await setEnglish(page);
  await page.clock.setFixedTime(new Date(studyMorning));
  const peer = await context.newPage();
  await setEnglish(peer);
  await peer.clock.setFixedTime(new Date(studyMorning));
  const requestPlan = (target: Page) =>
    target.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === todayPlan && response.request().method() === 'GET',
    );
  const manualGenerations: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === todayPlan && request.method() === 'POST')
      manualGenerations.push(request.url());
  });
  const [firstResponse, peerResponse] = await Promise.all([
    requestPlan(page),
    requestPlan(peer),
    page.goto('/plan'),
    peer.goto('/plan'),
  ]);
  const generated = await apiData<DailyPlanView>(firstResponse);
  expect(await apiData<DailyPlanView>(peerResponse)).toEqual(generated);
  expect(generated.date).toBe('2026-12-02');
  expect(generated.tasks.filter((task) => task.kind === 'review')).toHaveLength(2);
  const dictations = generated.tasks.filter((task) => task.kind === 'study');
  expect(dictations).toHaveLength(2);
  await expect(page.getByTestId('plan-task')).toHaveCount(4);
  await expect(page.getByRole('button', { name: /Generate today/ })).toHaveCount(0);
  expect(manualGenerations).toEqual([]);

  const launch = (taskId: string) =>
    page.request.post(`${todayPlan}/tasks/${taskId}/start`).then(apiData<SessionDetail>);
  const [started, sameSession] = await Promise.all([
    launch(dictations[0].id),
    launch(dictations[0].id),
  ]);
  expect(started.session.id).toBe(sameSession.session.id);
  await submitDictation(page, started, ['light', 'bridge']);
  const inProgress = await launch(dictations[1].id);
  await peer.close();
  await page.reload();
  const workload = page.getByRole('dialog', { name: 'Adjust workload' });
  await page.getByRole('button', { name: 'Adjust workload' }).click();
  await expect(workload.getByRole('radio', { name: 'Standard' })).toBeChecked();
  await workload.getByRole('radio', { name: 'Light' }).check();
  await expect(workload.getByRole('status')).toHaveText('Workload saved.');
  const setCount = async (label: string, value: string) => {
    const input = workload.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect
      .poll(async () => {
        const settings = await apiData<DailyPlanSettings>(await page.request.get(planSettings));
        return label === 'Daily reviews' ? settings.dailyReviewCount : settings.dailyDictationCount;
      })
      .toBe(Number(value));
    await expect(workload.getByRole('status')).toHaveText('Workload saved.');
  };
  await setCount('Daily reviews', '1');
  await setCount('New dictations', '0');
  await expect(workload.getByRole('radio', { name: 'Custom' })).toBeChecked();
  const balanced = await apiData<DailyPlanView>(await page.request.get(todayPlan));
  expect(balanced.id).toBe(generated.id);
  expect(balanced.tasks.filter((task) => task.kind === 'review')).toHaveLength(1);
  expect(balanced.tasks.filter((task) => task.kind === 'study')).toEqual([
    expect.objectContaining({
      id: dictations[0].id,
      status: 'completed',
      sessionId: started.session.id,
    }),
    expect.objectContaining({
      id: dictations[1].id,
      status: 'in_progress',
      sessionId: inProgress.session.id,
    }),
  ]);
  await englishUi(page);
  await phase14dScreenshot(page, 'today-auto-plan-workload');
  await expectNoOverflow(page, workload, 320);
  await expectNoOverflow(page, workload, 390);

  await page.goto('/settings#preferences');
  const tuning = page.getByRole('region', { name: 'Workload' });
  await expect(tuning.getByLabel('Daily reviews', { exact: true })).toHaveValue('1');
  await expect(tuning.getByLabel('New dictations', { exact: true })).toHaveValue('0');
  await englishUi(page);

  const rolledOver = '2026-12-02T16:00:01.000Z';
  await studyServer.setTime(rolledOver);
  await page.clock.setFixedTime(new Date(rolledOver));
  const [tomorrowResponse] = await Promise.all([requestPlan(page), page.goto('/plan')]);
  const tomorrow = await apiData<DailyPlanView>(tomorrowResponse);
  expect(tomorrow.date).toBe('2026-12-03');
  expect(tomorrow.id).not.toBe(balanced.id);
  expect(tomorrow.tasks).toHaveLength(1);
  expect(tomorrow.tasks[0]).toMatchObject({ kind: 'review' });
  expect(await apiData<DailyPlanView>(await page.request.get(todayPlan))).toEqual(tomorrow);
});

test('shortcut conflict replacement survives reload and the new keys move sentences and play audio', async ({
  page,
}) => {
  await setEnglish(page);
  const first = 'The library closes at six.';
  const second = 'We left the bicycles by the gate.';
  const material = await importReadyMaterial(
    page,
    'Transcript shortcut practice',
    `${first}\n\n${second}`,
    false,
  );
  await mockReviewMedia(page, material.materialId);
  await page.goto('/settings#shortcuts');
  const section = page.getByRole('region', { name: 'Keyboard shortcuts', exact: true });
  const row = (action: string) => section.locator(`[data-shortcut-action="${action}"]`);
  const record = async (action: string, key: string) => {
    const current = row(action);
    await current.getByRole('button', { name: /Record shortcut/ }).click();
    const recorder = current.getByRole('textbox', { name: /Recording shortcut for/ });
    await expect(recorder).toBeFocused();
    await recorder.press(key);
  };

  await record('transcript.prev', 'Control+Shift+U');
  await expect(row('transcript.prev').locator('kbd')).toContainText('U');
  await record('transcript.next', 'Control+Shift+U');
  const conflict = page.getByRole('dialog', { name: 'Shortcut conflict' });
  await expect(conflict).toContainText('Previous sentence');
  await conflict.getByRole('button', { name: 'Cancel' }).click();
  await expect(row('transcript.next').locator('kbd')).not.toContainText('U');
  await record('transcript.next', 'Control+Shift+U');
  await conflict.getByRole('button', { name: 'Replace' }).click();
  await expect(row('transcript.prev')).toContainText('Unbound');
  await record('transcript.playToggle', 'F8');
  await expect(row('transcript.playToggle').locator('kbd')).toHaveText('F8');

  await page.reload();
  await expect(row('transcript.next').locator('kbd')).toContainText('U');
  await expect(row('transcript.playToggle').locator('kbd')).toHaveText('F8');
  const overrides = await apiData<ShortcutOverrides>(await page.request.get(shortcutsPath));
  expect(overrides).toMatchObject({
    'transcript.next': 'Ctrl+Shift+KeyU',
    'transcript.playToggle': 'F8',
    'transcript.prev': null,
  });
  await expect(section.getByRole('heading', { name: 'Transcript proofreading' })).toBeInViewport();
  await expect(section.getByRole('heading', { name: 'Dictation', exact: true })).toBeInViewport();
  await englishUi(page);
  await phase14dScreenshot(page, 'settings-shortcuts');
  await expectNoOverflow(page, section, 320);
  await expectNoOverflow(page, section, 390);
  await page.setViewportSize({ width: 1440, height: 1000 });

  await page.goto(`/materials/${material.materialId}/edit?revision=${material.revisionId}`);
  const workspace = page.getByRole('region', { name: 'Transcript review workspace' });
  const original = workspace.getByLabel('Original sentence', { exact: true });
  await expect(original).toHaveValue(first);
  await original.press('Control+ArrowDown');
  await expect(original).toHaveValue(first);
  await original.press('Control+Shift+U');
  await expect(original).toHaveValue(second);
  await workspace.focus();
  const timeline = workspace.locator('.audio-alignment-editor');
  await expect(timeline.getByRole('button', { name: 'Play audio', exact: true })).toBeEnabled();
  await page.keyboard.press('F8');
  await expect(timeline.getByRole('button', { name: 'Pause audio', exact: true })).toBeVisible();
  await page.keyboard.press('F8');
  await expect(timeline.getByRole('button', { name: 'Play audio', exact: true })).toBeVisible();
  await englishUi(page);
});
