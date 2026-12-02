import { expect, test } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import ffmpeg from '@ffmpeg-installer/ffmpeg';
import { importReadyMaterial } from '../fixtures/ready-material';

test('the floating video player exports a bilingual SRT with keyboard and BOM controls', async ({
  page,
}) => {
  const material = await importReadyMaterial(
    page,
    'A walk before sunrise',
    'We walked along the river.\n\nThe first birds were singing.',
    false,
  );
  const video = spawnSync(ffmpeg.path, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=navy:s=320x180:r=10:d=8',
    '-an',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    'frag_keyframe+empty_moov+default_base_moof',
    '-f',
    'mp4',
    'pipe:1',
  ]);
  expect(video.status, video.stderr.toString()).toBe(0);
  const path = `**/api/v1/materials/${material.materialId}/video-source`;
  await page.route(path, (route) =>
    route.fulfill({
      json: {
        data: {
          materialId: material.materialId,
          status: 'ready',
          reason: null,
          width: 320,
          height: 180,
          durationMs: 8000,
          sourceUrl: null,
          fetchJobId: null,
        },
      },
    }),
  );
  await page.route(`${path}/playback`, (route) =>
    route.fulfill({ contentType: 'video/mp4', body: video.stdout }),
  );
  const root = `/api/v1/revisions/${material.revisionId}`;
  const detailResponse = await page.request.get(`/api/v1/materials/${material.materialId}`);
  const segments = (await detailResponse.json()).data.segments as { id: string }[];
  for (const [index, text] of ['我们沿着河边散步。', '最早起的鸟儿在歌唱。'].entries()) {
    expect(
      (
        await page.request.put(`${root}/translations/${segments[index]!.id}`, {
          data: { text, expectedVersion: null },
        })
      ).ok(),
    ).toBeTruthy();
  }

  await page.goto(`/materials/${material.materialId}/edit?revision=${material.revisionId}`);
  await page.getByRole('button', { name: '打开大视频预览' }).click();
  const player = page.getByRole('dialog', { name: '大视频预览', exact: true });
  const trigger = player.getByRole('button', { name: '导出 SRT 字幕' });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: '导出 SRT 字幕', exact: true });
  await expect(dialog.locator('pre')).toContainText('00:00:00,000 --> 00:00:04,000');
  const display = dialog.getByRole('combobox', { name: '字幕内容' });
  await display.focus();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(dialog.locator('pre')).toContainText(
    '我们沿着河边散步。 We walked along the river.',
  );
  await dialog.getByRole('checkbox', { name: '使用 UTF-8 BOM' }).check();

  const screenshot = process.env.LISTENING_SUBTITLE_EXPORT_SCREENSHOT;
  if (screenshot) await page.screenshot({ path: screenshot });
  const downloadPromise = page.waitForEvent('download');
  await dialog.getByRole('link', { name: '下载 SRT' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('A walk before sunrise-bilingual-zh-en.srt');
  const bytes = await readFile((await download.path())!);
  expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
  expect(bytes.toString('utf8')).toContain('我们沿着河边散步。\r\nWe walked along the river.');

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(player).toBeVisible();
});

test('the mobile overview localizes the SRT dialog and explains missing translations', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('listening.locale', 'en'));
  const material = await importReadyMaterial(page, 'Morning news', 'Good morning.', true);
  const detail = (await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json())
    .data;
  const segment = detail.segments[0];
  const exercise = await page.request.post('/api/v1/exercises', {
    data: {
      materialId: material.materialId,
      materialRevisionId: material.revisionId,
      title: 'Morning news',
      mode: 'manual',
      segmentIds: [segment.id],
      blanks: [
        {
          segmentId: segment.id,
          startOffset: 0,
          endOffset: 4,
          acceptedAnswers: [],
          metadataSource: 'user',
        },
      ],
    },
  });
  expect(exercise.ok()).toBeTruthy();
  await page.goto(`/materials/${material.materialId}?step=overview`);
  await page.getByRole('button', { name: 'Export SRT subtitles' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export SRT subtitles' });
  await dialog.getByRole('combobox', { name: 'Subtitle content' }).click();
  await page.getByRole('option', { name: 'Translation only' }).click();
  await expect(dialog.getByText('1 cue needs a Chinese translation.')).toBeVisible();
  await expect(
    dialog.getByRole('link', { name: 'Configure a sentence translation model' }),
  ).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Translate & Export' })).toBeDisabled();
  await expect(dialog.getByRole('link', { name: 'Download SRT' })).toHaveCount(0);
  const mobile = process.env.LISTENING_SUBTITLE_EXPORT_MOBILE_SCREENSHOT;
  if (mobile) await page.screenshot({ path: mobile });
  await page.setViewportSize({ width: 320, height: 740 });
  expect(await dialog.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(320);
});

test('Translate & Export explicitly queues a task and downloads when the translations arrive', async ({
  page,
}) => {
  const material = await importReadyMaterial(page, 'Queue fixture', 'Good morning.', false);
  const root = `/api/v1/revisions/${material.revisionId}`;
  const detail = (await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json())
    .data;
  const segmentId = detail.segments[0].id;
  let queued = 0;
  let polled = 0;
  await page.route(`**${root}/subtitle-export/bilingual-en-zh`, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({
      response,
      json: { ...body, data: { ...body.data, modelConfigured: true } },
    });
  });
  await page.route(`**${root}/translations/generate`, async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      scope: 'missing',
      includeExcluded: true,
      segmentIds: [segmentId],
    });
    queued++;
    await route.fulfill({ json: { data: { id: 'subtitle-translation-task', status: 'queued' } } });
  });
  await page.route('**/api/v1/jobs/subtitle-translation-task?view=summary', async (route) => {
    polled++;
    if (polled === 1) {
      await route.fulfill({
        json: { data: { id: 'subtitle-translation-task', status: 'running' } },
      });
      return;
    }
    const saved = await page.request.put(`${root}/translations/${segmentId}`, {
      data: { text: '早上好。', expectedVersion: null },
    });
    expect(saved.ok()).toBeTruthy();
    await route.fulfill({
      json: { data: { id: 'subtitle-translation-task', status: 'succeeded' } },
    });
  });

  await page.goto(`/materials/${material.materialId}/edit?revision=${material.revisionId}`);
  await page.getByRole('button', { name: '导出 SRT 字幕' }).click();
  const dialog = page.getByRole('dialog', { name: '导出 SRT 字幕' });
  await dialog.getByRole('combobox', { name: '字幕内容' }).click();
  await dialog.getByRole('option', { name: '双语（英文在上）' }).click();
  const action = dialog.getByRole('button', { name: '翻译并导出' });
  await expect(action).toBeEnabled();
  expect(queued).toBe(0);
  await expect(dialog.getByRole('link', { name: '下载 SRT' })).toHaveCount(0);
  const downloading = page.waitForEvent('download');
  await action.click();
  await expect(dialog.getByText(/翻译任务已排队或正在运行/u)).toBeVisible();
  const download = await downloading;
  expect(await readFile((await download.path())!, 'utf8')).toContain('Good morning.\r\n早上好。');
  expect(queued).toBe(1);
  await expect(dialog.getByRole('link', { name: '下载 SRT' })).toBeVisible();
});
