import { expect, test, type Page } from '@playwright/test';
import type { LocalSpeechSettings, TaskProgressStep, TaskRecord } from '@listening/contracts';
import { taskReadRoute, taskSummary } from './task-fixtures';

const MB = 1024 * 1024;

function settingsWith(overrides: Partial<LocalSpeechSettings> = {}): LocalSpeechSettings {
  return {
    downloadSource: 'https://huggingface.co',
    pythonIndex: null,
    ffmpegSource: 'auto',
    runtime: { configured: false, reason: '本地运行环境未安装，安装后即可离线转写。' },
    models: [
      {
        id: 'small.en',
        name: 'Whisper small.en',
        sizeBytes: 464 * MB,
        downloadedBytes: 0,
        state: 'missing',
        downloadJobId: null,
        secondsPerAudioSecond: 0.19,
      },
    ],
    ...overrides,
  };
}

function runningTask(
  id: string,
  type: TaskRecord['type'],
  step: Partial<TaskProgressStep> & Pick<TaskProgressStep, 'key' | 'label'>,
  status: TaskRecord['status'] = 'running',
): TaskRecord {
  const at = new Date().toISOString();
  return {
    id,
    type,
    status,
    stage: step.label,
    input: {},
    createdAt: at,
    updatedAt: at,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    checkpoints: {},
    history: [],
    events: [],
    progress: {
      runId: 'run-1',
      startedAt: at,
      updatedAt: at,
      currentStepKey: step.key,
      steps: [
        {
          status: status === 'succeeded' ? 'completed' : 'running',
          startedAt: at,
          updatedAt: at,
          ...step,
        },
      ],
    },
  };
}

async function routeLocalSpeech(page: Page, read: () => LocalSpeechSettings) {
  await page.route('**/api/v1/local-speech', (route) => route.fulfill({ json: { data: read() } }));
}

test('settings install the offline runtime from a task instead of showing a shell command', async ({
  page,
}) => {
  let settings = settingsWith();
  let task = runningTask('runtime-install-1', 'local_runtime_install', {
    key: 'install',
    label: '安装依赖',
  });
  const indexes: unknown[] = [];
  let installCalls = 0;
  await routeLocalSpeech(page, () => settings);
  await page.route('**/api/v1/local-speech/python-index', async (route) => {
    const body = route.request().postDataJSON() as { pythonIndex: string | null };
    indexes.push(body);
    settings = { ...settings, pythonIndex: body.pythonIndex };
    return route.fulfill({ json: { data: settings } });
  });
  await page.route('**/api/v1/local-runtime/install', async (route) => {
    installCalls += 1;
    return route.fulfill({ json: { data: { jobId: task.id } } });
  });
  await page.route(taskReadRoute(task.id), (route) =>
    route.fulfill({ json: { data: taskSummary(task) } }),
  );

  await page.goto('/settings#components');
  const panel = page.locator('.settings-local-speech');
  await expect(panel.locator('#local-speech')).toContainText('本地运行环境未安装');
  await expect(panel).not.toContainText(/bash|scripts\/|pnpm /u);

  const index = panel.getByRole('group', { name: /Python 软件包源/u });
  await panel.getByText('Python 包镜像源与模型下载源', { exact: true }).click();
  await expect(index.getByRole('radio', { name: /PyPI 官方/u })).toBeChecked();
  await index.getByRole('radio', { name: /清华 TUNA 镜像/u }).check();
  await expect(index.getByRole('status')).toHaveText('已保存');
  await index.getByRole('radio', { name: /PyPI 官方/u }).check();
  await expect
    .poll(() => indexes)
    .toEqual([{ pythonIndex: 'https://pypi.tuna.tsinghua.edu.cn/simple' }, { pythonIndex: null }]);

  await panel.getByRole('button', { name: '安装本地运行环境' }).click();
  const banner = panel.locator('.transcript-task-banner');
  await expect(banner).toContainText('安装本地运行环境');
  await expect(banner).toContainText('安装依赖');
  // Installing has no reliable total, so the bar stays indeterminate instead of showing 0%.
  await expect(banner.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
  await expect(banner).toContainText('剩余时间待测');
  expect(installCalls).toBe(1);

  task = runningTask(
    task.id,
    'local_runtime_install',
    { key: 'verify', label: '验证环境' },
    'succeeded',
  );
  settings = { ...settings, runtime: { configured: true, reason: null } };
  await expect(panel.locator('#local-speech')).not.toContainText('本地运行环境未安装');
  await expect(panel).toContainText('转写只在本机处理');
});

test('a model download reports megabytes, speed and remaining time', async ({ page }) => {
  const taskId = 'model-download-bytes';
  const startedAt = Date.now();
  const settings = settingsWith({
    runtime: { configured: true, reason: null },
    models: [
      {
        ...settingsWith().models[0]!,
        sizeBytes: 1_621_667_421,
        downloadedBytes: 319_884_519,
        state: 'downloading',
        downloadJobId: taskId,
      },
    ],
  });
  await routeLocalSpeech(page, () => settings);
  await page.route(taskReadRoute(taskId), (route) => {
    const done = 319_884_519 + Math.round(((Date.now() - startedAt) / 1000) * 8 * MB);
    const task = runningTask(taskId, 'local_model_download', {
      key: 'download',
      label: '下载模型',
      completedUnits: done,
      totalUnits: 1_621_667_421,
      unit: 'bytes',
      unitLabel: '字节',
    });
    return route.fulfill({ json: { data: taskSummary(task) } });
  });

  await page.goto('/settings#local-speech');
  const banner = page.locator('.settings-local-speech .transcript-task-banner');
  await expect(banner).toContainText(/下载模型 · \d+ MB \/ 1\.51 GB/u);
  await expect(banner).not.toContainText('字节');
  await expect(banner).toContainText(/\d+(\.\d)? MB\/s/u, { timeout: 15_000 });
  await expect(banner).toContainText(/剩余约 \d/u);
});

test('MinerU tests the address and key being edited without saving them', async ({ page }) => {
  const bodies: unknown[] = [];
  let hold = false;
  await page.route('**/api/v1/settings/document-parser/test', async (route) => {
    bodies.push(route.request().postDataJSON());
    if (hold) return; // left pending until the learner cancels
    return route.fulfill({
      json: { data: { ok: false, durationMs: 1200, message: 'MinerU 拒绝了这个密钥。' } },
    });
  });
  let saves = 0;
  await page.route('**/api/v1/settings/document-parser', (route) => {
    saves += 1;
    return route.fallback();
  });

  await page.goto('/settings#models');
  const card = page.locator('.document-parser-card');
  await card.getByLabel('服务地址').fill('https://mineru.example/api/v4');
  await card.getByLabel(/API 密钥/u).fill('fixture-key');
  await card.getByRole('button', { name: '测试连接' }).click();
  const result = card.locator('.provider-model__test');
  await expect(result).toHaveText('未通过，用时 1.2 秒。MinerU 拒绝了这个密钥。');
  expect(bodies).toEqual([{ baseURL: 'https://mineru.example/api/v4', apiKey: 'fixture-key' }]);
  expect(saves).toBe(0);

  // The result describes the values it ran with, so editing them clears it.
  await card.getByLabel('服务地址').fill('https://mineru.example/api/v5');
  await expect(result).toHaveCount(0);

  hold = true;
  await card.getByRole('button', { name: '测试连接' }).click();
  await expect(result).toContainText('正在测试，最多等 15 秒');
  await card.getByRole('button', { name: '取消测试' }).click();
  await expect(result).toContainText('测试已取消。');
  await expect(card.getByRole('button', { name: '测试连接' })).toBeEnabled();
});
