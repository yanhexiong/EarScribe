import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { expect, test } from '@playwright/test';
import type { MaterialDetail, ModelSettingsView } from '@listening/contracts';
import { speechWav } from '../fixtures/speech-audio';

test('edits an audio-less material and generates cancellable, aligned audio from the transcript', async ({
  page,
}) => {
  let pause = true;
  let closed = false;
  const inputs: string[] = [];
  const upstream = createHttpServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/audio/speech') {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    inputs.push(JSON.parse(Buffer.concat(chunks).toString()).input);
    if (pause)
      response.once('close', () => {
        closed = true;
      });
    else response.writeHead(200, { 'Content-Type': 'audio/wav' }).end(speechWav(600));
  }).listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const { port } = upstream.address() as AddressInfo;
  const featuresPath = '/api/v1/settings/features';
  const original = (await (await page.request.get('/api/v1/settings/models')).json())
    .data as ModelSettingsView;
  let providerId: string | undefined;
  try {
    const lines = ['The sun rose over the river.', 'The windows caught the light.'];
    const transcript = lines.join('\n\n');
    const material = await page.request.post('/api/v1/materials/import', {
      multipart: {
        title: 'Phase 8 reading fixture',
        format: 'text',
        text: transcript,
      },
    });
    expect(material.ok()).toBe(true);
    const { materialId } = (await material.json()).data;
    const path = `/materials/${materialId}`;
    const revision = await page.request.post('/api/v1' + path + '/revisions', {
      data: {
        correctedText: transcript,
        transcriptKind: 'provided',
        status: 'draft',
        segments: lines.map((text) => ({
          text,
          textStartOffset: transcript.indexOf(text),
          textEndOffset: transcript.indexOf(text) + text.length,
        })),
      },
    });
    expect(revision.ok()).toBe(true);
    await page.goto(path);
    const back = page.getByRole('link', { name: '返回材料库', exact: true });
    await expect(back).toBeHidden();
    const workflow = page.getByRole('navigation', { name: '材料制作步骤' });
    await expect(workflow.getByRole('button', { name: /文稿准备与校对/ })).toHaveAttribute(
      'aria-current',
      'step',
    );
    await expect(workflow.getByRole('button', { name: /制作挖空练习/ })).toBeDisabled();
    await expect(workflow.getByRole('button', { name: /总览与微调/ })).toBeDisabled();
    const transcriptPreview = page.getByRole('region', { name: '原文与时间片段' });
    for (const line of lines) await expect(transcriptPreview.getByText(line)).toBeVisible();
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(back).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect(page.locator('.material-hero-actions').getByRole('button').last()).toHaveText(
      '删除材料',
    );
    await expect(page.getByRole('button', { name: '添加本地音频' })).toBeVisible();
    await expect(page.getByRole('link', { name: '语音合成设置' })).toHaveAttribute(
      'href',
      '/settings#models',
    );
    await expect(page.getByRole('button', { name: 'AI 语音合成音频' })).toBeDisabled();
    await expect(page.getByRole('region', { name: '生成学习材料' })).toHaveCount(0);
    await page.getByRole('button', { name: '编辑信息' }).click();
    const dialog = page.getByRole('dialog', { name: '编辑信息' });
    await dialog.getByLabel('标题').fill('  The river in the morning  ');
    await dialog.getByLabel('系列').fill('Morning readings');
    await dialog.getByLabel('章节').fill('Chapter 2');
    await dialog.getByLabel('朗读者').fill('Alex');
    await dialog.getByLabel('难度').fill('B1');
    await dialog.getByRole('button', { name: '保存信息' }).click();
    await expect(page.getByRole('heading', { name: 'The river in the morning' })).toBeVisible();
    await expect(page.locator('.material-hero')).toContainText(
      'Morning readings · Chapter 2 · Alex',
    );

    const created = await page.request.post('/api/v1/settings/providers', {
      data: {
        name: 'Synthetic local TTS',
        protocol: 'openai-speech',
        baseURL: `http://127.0.0.1:${port}/v1`,
        models: [{ id: 'fixture-tts', capabilities: ['tts'], voice: 'nova' }],
      },
    });
    expect(created.ok()).toBe(true);
    const added = (await created.json()).data as ModelSettingsView;
    providerId = added.providers.at(-1)!.id;
    const configured = await page.request.put(featuresPath, {
      data: { features: { ...original.features, tts: { providerId, model: 'fixture-tts' } } },
    });
    expect(configured.ok()).toBe(true);
    await page.getByRole('link', { name: '编辑文稿', exact: true }).click();
    const generate = page.getByRole('button', { name: 'AI 语音合成音频' });
    await expect(generate).toBeEnabled();
    await generate.click();
    await expect.poll(() => inputs.length).toBe(1);
    await expect(page.getByRole('button', { name: '正在逐句合成音频…' })).toBeDisabled();
    await page.getByRole('button', { name: '取消语音合成' }).click();
    await expect(page.getByText('已取消语音合成。')).toBeVisible();
    await expect.poll(() => closed).toBe(true);
    expect(
      ((await (await page.request.get('/api/v1' + path)).json()).data as MaterialDetail).material
        .mediaId,
    ).toBeNull();

    pause = false;
    await generate.click();
    await expect(page.getByText('语音合成完成，已为每句添加时间定位。')).toBeVisible();
    const detail = (await (await page.request.get('/api/v1' + path)).json()).data as MaterialDetail;
    expect(detail.material.mediaId).toBeTruthy();
    expect(detail.material.durationMs).toBe(1520);
    expect(detail.revision?.status).toBe('draft');
    expect(
      detail.segments.map(({ timeStartMs, timeEndMs, alignmentStatus }) => [
        timeStartMs,
        timeEndMs,
        alignmentStatus,
      ]),
    ).toEqual([
      [0, 600, 'aligned'],
      [920, 1520, 'aligned'],
    ]);
    await expect(
      page
        .getByRole('navigation', { name: '材料制作步骤' })
        .getByRole('button', { name: /制作挖空练习/ }),
    ).toBeDisabled();
  } finally {
    if (providerId) {
      await page.request.put(featuresPath, { data: { features: original.features } });
      await page.request.delete(`/api/v1/settings/providers/${providerId}`);
    }
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});
