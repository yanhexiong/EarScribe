import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect, test as base, type APIResponse, type Page } from '@playwright/test';
import type {
  DraftExerciseResult,
  DueReviewItem,
  MaterialDetail,
  SessionDetail,
  SubmitReviewAnswerResult,
} from '@listening/contracts';
import { importReadyMaterial } from '../fixtures/ready-material';

export const studyMorning = '2026-12-02T01:30:00.000Z';

type StudyServer = { url: string; setTime(at: string): Promise<void> };

export const test = base.extend<{ studyServer: StudyServer }>({
  baseURL: async ({ studyServer }, use) => use(studyServer.url),
  studyServer: async ({}, use) => {
    const data = await mkdtemp(join(tmpdir(), 'listening-phase14d-'));
    const child = fork(fileURLToPath(new URL('../../dist/server.js', import.meta.url)), [], {
      execArgv: ['--import', new URL('./phase14d-study-clock.mjs', import.meta.url).href],
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(([key]) => !key.startsWith('LISTENING_')),
        ),
        LISTENING_HOST: '127.0.0.1',
        LISTENING_PORT: '0',
        LISTENING_DATA_DIR: join(data, 'data'),
        LISTENING_EXTENSIONS_DIR: join(data, 'extensions'),
        LISTENING_CACHE_DIR: join(data, 'cache'),
        LISTENING_DESKTOP_CONFIG_DIR: join(data, 'desktop-config'),
        LISTENING_WORKER_MODE: 'on-demand',
        LISTENING_E2E_START_TIME: studyMorning,
      },
    });
    child.stdout?.resume();
    let stderr = '';
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    const stopped = once(child, 'exit');
    try {
      const [{ type, port }] = await Promise.race([
        once(child, 'message', { signal: AbortSignal.timeout(15_000) }),
        stopped.then(([code]) => {
          throw new Error(`Study fixture server exited (${code})\n${stderr}`);
        }),
      ]);
      expect(type).toBe('listening-server-ready');
      await use({
        url: `http://127.0.0.1:${port}`,
        async setTime(at) {
          const response = once(child, 'message', { signal: AbortSignal.timeout(5000) });
          child.send({ type: 'e2e-study-time', at });
          expect(await response).toEqual([{ type: 'e2e-study-time', at }]);
        },
      });
    } finally {
      if (child.connected) child.send({ type: 'listening-shutdown', protocol: 1 });
      await Promise.race([stopped, setTimeout(12_000, undefined, { ref: false })]);
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await stopped;
      await rm(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  },
});

export async function apiData<T>(response: Pick<APIResponse, 'ok' | 'text' | 'json'>): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).data as T;
}

export async function readyExercise(page: Page, title: string) {
  const sentences = ['Morning light crossed the river.', 'We waited by the wooden bridge.'];
  const fixture = await importReadyMaterial(page, title, sentences.join('\n\n'));
  const detail = await apiData<MaterialDetail>(
    await page.request.get(`/api/v1/materials/${fixture.materialId}`),
  );
  const draft = await apiData<DraftExerciseResult>(
    await page.request.post('/api/v1/exercises', {
      data: {
        materialId: fixture.materialId,
        materialRevisionId: fixture.revisionId,
        title,
        segmentIds: detail.segments.map(({ id }) => id),
        blanks: detail.segments.map(({ id, text }, index) => {
          const word = index === 0 ? 'light' : 'bridge';
          const startOffset = text.indexOf(word);
          return { segmentId: id, startOffset, endOffset: startOffset + word.length };
        }),
      },
    }),
  );
  await apiData(
    await page.request.post(`/api/v1/exercises/${draft.exerciseVersion.id}/publish`, {
      data: { expectedVersion: draft.exerciseVersion.version },
    }),
  );
  return { ...fixture, exerciseVersionId: draft.exerciseVersion.id };
}

export async function startDictation(page: Page, exerciseVersionId: string) {
  return apiData<SessionDetail>(
    await page.request.post('/api/v1/sessions', { data: { exerciseVersionId } }),
  );
}

export async function submitDictation(page: Page, session: SessionDetail, answers: string[]) {
  return apiData<SessionDetail>(
    await page.request.post(`/api/v1/sessions/${session.session.id}/submit`, {
      data: {
        expectedVersion: session.session.version,
        submissionId: `phase14d-${session.session.id}`,
        answersByBlank: Object.fromEntries(
          session.blanks.map(({ id }, index) => [id, answers[index]]),
        ),
      },
    }),
  );
}

export async function dueReviews(page: Page) {
  return apiData<DueReviewItem[]>(await page.request.get('/api/v1/reviews/due'));
}

export async function completeReview(page: Page, item: DueReviewItem, answer: string) {
  const path = `/api/v1/reviews/${item.card.id}`;
  const { reviewAttempt } = await apiData<SubmitReviewAnswerResult>(
    await page.request.post(`${path}/attempts`, {
      data: {
        expectedCardVersion: item.card.version,
        submissionId: `phase14d-answer-${item.card.id}`,
        answer,
      },
    }),
  );
  await apiData(
    await page.request.post(`${path}/grade`, {
      data: {
        reviewAttemptId: reviewAttempt.id,
        expectedCardVersion: item.card.version,
        submissionId: `phase14d-rating-${item.card.id}`,
        rating: 'easy',
      },
    }),
  );
}

export async function phase14dScreenshot(page: Page, name: string) {
  const directory = process.env.LISTENING_PHASE14D_SCREENSHOTS;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `phase14d-${name}.png`), animations: 'disabled' });
}

export async function englishUi(page: Page) {
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  expect(
    await page.evaluate(() => {
      const cjk = /[\p{Script=Han}\u3000-\u303f\uff01-\uff60]/u;
      const labels = [
        'aria-label',
        'aria-description',
        'aria-valuetext',
        'title',
        'placeholder',
        'data-tooltip',
        'alt',
      ];
      return [
        ...document.body.innerText.split('\n'),
        ...Array.from(document.querySelectorAll(labels.map((key) => `[${key}]`).join(',')))
          .filter(
            (element) =>
              element.getClientRects().length && getComputedStyle(element).visibility === 'visible',
          )
          .flatMap((element) => labels.map((key) => element.getAttribute(key) ?? '')),
      ].filter((text) => cjk.test(text));
    }),
  ).toEqual([]);
  await expect(
    page.locator('select, datalist, input[type=date], audio[controls], video[controls]'),
  ).toHaveCount(0);
}
