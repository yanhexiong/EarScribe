import { expect, test } from '@playwright/test';
import { chooseStudioOption } from './studio-controls';
import type { TextProcessingConfig } from '@listening/contracts';
import { fixtureWav } from '../fixtures/ready-material';

async function materialStep(
  page: import('@playwright/test').Page,
  step: 'transcript' | 'cloze' | 'overview',
) {
  const label = { transcript: '文稿准备与校对', cloze: '制作挖空练习', overview: '总览与微调' }[
    step
  ];
  const button = page
    .getByRole('navigation', { name: '材料制作步骤' })
    .getByRole('button', { name: new RegExp(label) });
  if ((await button.textContent())?.includes('制作挖空练习') && (await button.isDisabled())) {
    await page.getByRole('button', { name: '完成校对，进入挖空', exact: true }).first().click();
  } else await button.click();
  await expect(button).toHaveAttribute('aria-current', 'step');
}

test('General settings edit opening cleanup independently from material processing defaults', async ({
  page,
}) => {
  const initialResponse = await page.request.get('/api/v1/text-processing');
  expect(initialResponse.ok()).toBeTruthy();
  const initial = (await initialResponse.json()).data as TextProcessingConfig;

  try {
    await page.goto('/discover?tab=rules&rules=cleanup');
    await expect(page).toHaveURL(/\/settings#text-processing$/);
    await page.locator('#text-processing summary').click();
    const settings = page.getByRole('region', { name: '开场内容清洗规则', exact: true });
    await expect(settings).toBeVisible();
    await expect(settings.getByRole('heading', { name: '开场内容清洗', exact: true })).toHaveCount(
      0,
    );
    await expect(page.getByLabel('长句阈值（词）', { exact: true })).toBeVisible();
    await expect(page.getByLabel('最短静音（秒）')).toBeVisible();
    await expect(settings.getByLabel('长句阈值（词）')).toHaveCount(0);
    await expect(page.locator('.source-feature')).toHaveCount(0);
    await settings.getByRole('button', { name: '新增清洗规则', exact: true }).click();

    const rule = settings.locator('.text-processing-settings__rule').last();
    const nameInput = rule.locator('input[aria-label^="规则名称 "]');
    const nameLabel = await nameInput.getAttribute('aria-label');
    const ruleId = nameLabel?.slice('规则名称 '.length);
    if (!ruleId) throw new Error('新增清洗规则没有规则标识');
    await nameInput.fill('E2E opening phrase');
    await chooseStudioOption(
      rule.getByLabel(`规则范围 ${ruleId}`, { exact: true }),
      'document_start',
    );
    await chooseStudioOption(rule.getByLabel(`规则类型 ${ruleId}`, { exact: true }), 'prefix');
    await rule.locator(`textarea[aria-label="规则匹配内容 ${ruleId}"]`).fill('Morning Briefing\n');
    await rule.locator(`input[aria-label="元数据字段名 ${ruleId}"]`).fill('program');
    await settings.getByRole('button', { name: '保存清洗配置', exact: true }).click();
    await expect(settings.getByRole('status')).toContainText('开场内容清洗规则已保存');

    const savedResponse = await page.request.get('/api/v1/text-processing');
    const saved = (await savedResponse.json()).data as TextProcessingConfig;
    expect(saved.rules.some((entry) => entry.id === ruleId && entry.enabled)).toBe(true);
    await settings
      .getByLabel('文本处理预览原文')
      .fill('Morning Briefing\nToday the weather is clear, clouds are thin, and winds are light.');
    await settings.getByRole('button', { name: '预览处理结果', exact: true }).click();
    const result = settings.getByLabel('文本处理预览结果');
    const columns = result.locator('.text-processing-settings__result-columns section');
    await expect(columns.first()).toContainText('program');
    await expect(columns.first()).toContainText('Morning Briefing');
    await expect(columns.last()).not.toContainText('Morning Briefing');
    await expect(columns.last()).toContainText('Today the weather is clear');
    await expect(result.locator('.text-processing-settings__segments')).toHaveCount(0);
    expect(
      (await (await page.request.get('/api/v1/text-processing')).json()).data.maxSentenceWords,
    ).toBe(initial.maxSentenceWords ?? 25);
  } finally {
    const latestResponse = await page.request.get('/api/v1/text-processing').catch(() => null);
    if (latestResponse?.ok()) {
      const latest = (await latestResponse.json()).data as TextProcessingConfig;
      await page.request.put('/api/v1/text-processing', {
        data: {
          expectedVersion: latest.version,
          splitOnCommas: initial.splitOnCommas,
          maxSentenceWords: initial.maxSentenceWords ?? 25,
          rules: initial.rules,
        },
      });
    }
  }
});

test('process an existing text material through shared rules and lock extracted metadata out of cloze', async ({
  page,
}) => {
  const initialResponse = await page.request.get('/api/v1/text-processing');
  expect(initialResponse.ok()).toBeTruthy();
  const initial = (await initialResponse.json()).data as TextProcessingConfig;
  const ruleId = 'e2e-opening-' + Date.now();
  const title = 'Shared rules material ' + Date.now();

  try {
    const savedRules = await page.request.put('/api/v1/text-processing', {
      data: {
        expectedVersion: initial.version,
        splitOnCommas: true,
        maxSentenceWords: 25,
        rules: [
          ...initial.rules,
          {
            id: ruleId,
            name: 'E2E fixed opening',
            enabled: true,
            scope: 'document_start',
            match: { type: 'prefix', text: 'Opening studio.' },
            metadataKey: 'program',
          },
        ],
      },
    });
    expect(savedRules.ok()).toBeTruthy();

    const importedResponse = await page.request.post('/api/v1/materials/import', {
      multipart: {
        title,
        format: 'srt',
        audio: { name: 'opening.wav', mimeType: 'audio/wav', buffer: fixtureWav() },
        text: '1\n00:00:01,000 --> 00:00:02,500\nOpening studio.\n\n2\n00:00:02,500 --> 00:00:07,000\nToday is clear, clouds are thin, and winds are calm.\n',
      },
    });
    expect(importedResponse.ok()).toBeTruthy();
    const imported = (await importedResponse.json()).data as {
      materialId: string;
      revisionId: string;
    };

    await page.goto('/materials/' + imported.materialId + '/edit?step=transcript');
    const processResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/v1/materials/' + imported.materialId + '/process') &&
        response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: '处理设置', exact: true }).click();
    await page.getByRole('button', { name: '按规则清洗与切分', exact: true }).click();
    const taskResponse = await processResponse;
    expect(taskResponse.ok()).toBeTruthy();
    const { jobId } = (await taskResponse.json()).data as { jobId: string };
    await expect(page).toHaveURL(/\/jobs/);

    await expect
      .poll(async () => {
        const response = await page.request.get('/api/v1/jobs/' + jobId);
        if (!response.ok()) return '';
        const task = (await response.json()).data as { status: string };
        return task.status;
      })
      .toBe('needs_review');
    const completedTask = (await (await page.request.get('/api/v1/jobs/' + jobId)).json()).data as {
      output?: { materialId?: string; revisionId?: string };
    };
    const outputRevisionId = completedTask?.output?.revisionId;
    expect(outputRevisionId).toBeTruthy();
    expect(completedTask.output?.materialId).toBe(imported.materialId);

    const resultLink = page
      .locator('.task-row')
      .getByRole('link', { name: '校对清洗结果', exact: true })
      .and(page.locator(`[href^="/materials/${imported.materialId}/edit"]`));
    await expect(resultLink).toBeVisible();
    await expect(resultLink).toHaveAttribute('href', expect.stringContaining(outputRevisionId!));
    await resultLink.click();
    await expect(page).toHaveURL(
      new RegExp('/materials/' + imported.materialId + '/edit\\?.*revision='),
    );
    await materialStep(page, 'transcript');

    const savedDetail = (
      await (
        await page.request.get(
          `/api/v1/materials/${imported.materialId}?revisionId=${outputRevisionId}`,
        )
      ).json()
    ).data;
    const metadata = savedDetail.segments.find(
      (segment: { metadata?: unknown }) => segment.metadata,
    );
    expect(metadata).toMatchObject({
      text: 'Opening studio.',
      excludedFromExercises: true,
      metadata: { key: 'program' },
      timeStartMs: 1000,
      timeEndMs: 2500,
    });
    const segmentRows = page.locator('.review-sentence-row');
    await expect(segmentRows).toHaveCount(1);
    await expect(segmentRows).not.toContainText('Opening studio.');
    await expect(page.getByLabel('本句原文', { exact: true })).toHaveValue(
      'Today is clear, clouds are thin, and winds are calm.',
    );
    await materialStep(page, 'cloze');
    await expect(page.getByRole('region', { name: '已校对文稿' })).not.toContainText(
      'Opening studio.',
    );
    await expect(page.getByRole('group', { name: '逐词选择挖空' })).toContainText('Today is clear');
    await expect(page.getByRole('group', { name: '逐词选择挖空' })).not.toContainText(
      'Opening studio.',
    );
  } finally {
    const latestResponse = await page.request.get('/api/v1/text-processing').catch(() => null);
    if (latestResponse?.ok()) {
      const latest = (await latestResponse.json()).data as TextProcessingConfig;
      await page.request.put('/api/v1/text-processing', {
        data: {
          expectedVersion: latest.version,
          splitOnCommas: initial.splitOnCommas,
          maxSentenceWords: initial.maxSentenceWords ?? 25,
          rules: initial.rules,
        },
      });
    }
  }
});
