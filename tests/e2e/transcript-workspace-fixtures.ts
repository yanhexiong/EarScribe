import type { Page } from '@playwright/test';
import type { TranscriptCapabilities } from '@listening/contracts';

export const configuredTranscriptCapabilities: TranscriptCapabilities = {
  ocr: {
    local: { configured: true, reason: null },
    api: { configured: true, model: 'fixture-vision' },
    performance: {
      engine: 'local_bilingual',
      secondsPerFrame: 0.25,
      skipRatio: 0.7,
      sampledFrames: 100,
      observedAt: '2026-10-31T00:00:00.000Z',
    },
  },
  speech: {
    configured: true,
    model: 'fixture-whisper-large',
    localConfigured: false,
    reason: '本地语音转写尚未接入',
    secondsPerAudioSecond: 0.15,
    pricePerMinuteCny: 0.01,
  },
};
export async function mockTranscriptCapabilities(
  page: Page,
  value = configuredTranscriptCapabilities,
) {
  await page.route('**/api/v1/materials/*/transcript-capabilities', (route) =>
    route.fulfill({ json: { data: value } }),
  );
}
export async function openAcquisition(page: Page) {
  await page.getByText('获取文稿', { exact: true }).first().waitFor();
  const menu = page.locator('.transcript-acquisition-menu');
  if (
    (await menu.count()) &&
    (await menu.locator('details.transcript-acquisition-menu__details').getAttribute('open')) ===
      null
  )
    await menu.locator('details.transcript-acquisition-menu__details > summary').click();
}
export async function openSpeechDialog(page: Page) {
  await page.getByText('获取文稿', { exact: true }).first().waitFor();
  const menu = page.locator('.transcript-acquisition-menu');
  if (await menu.count()) {
    await openAcquisition(page);
    await menu.getByRole('button', { name: /重新语音转写/ }).click();
  } else {
    await page.getByRole('radio', { name: /语音转写/ }).check();
    await page.getByRole('button', { name: '继续', exact: true }).click();
  }
  return page.getByRole('dialog', { name: '语音转写', exact: true });
}
export async function openOcrDialog(page: Page) {
  await page.getByText('获取文稿', { exact: true }).first().waitFor();
  const menu = page.locator('.transcript-acquisition-menu');
  if (await menu.count()) {
    await openAcquisition(page);
    await menu.getByRole('button', { name: /重新识别画面字幕/ }).click();
  } else {
    await page.getByRole('radio', { name: /识别画面字幕/ }).check();
    await page.getByRole('button', { name: '继续', exact: true }).click();
  }
  return page.getByRole('dialog', { name: '识别画面字幕', exact: true });
}
