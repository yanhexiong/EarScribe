import type { ComponentId, ComponentView } from '@listening/contracts';
import { expect, it } from 'vitest';
import { describeImportCapabilities } from './import-capabilities.js';

function component(
  id: ComponentId,
  source: ComponentView['source'] = 'managed',
  jobId: string | null = null,
): ComponentView {
  return {
    id,
    source,
    jobId,
    removable: false,
    downloadBytes: null,
    installedBytes: null,
    path: null,
  };
}

it('describes missing tools, pending installs, local extraction, and required OCR configuration', () => {
  const results = describeImportCapabilities([component('ffmpeg', 'missing', 'install-1')], false);
  expect(results.find(({ id }) => id === 'video-import')).toMatchObject({
    status: 'installing',
    dependencies: [
      { id: 'yt-dlp', componentId: 'yt-dlp', status: 'missing' },
      { id: 'ffmpeg', status: 'installing', jobId: 'install-1' },
    ],
  });
  expect(results.find(({ id }) => id === 'document-extraction')?.status).toBe('ready');
  expect(results.find(({ id }) => id === 'document-ocr')).toMatchObject({
    status: 'configuration_required',
    settingsPath: '/settings#mineru',
  });
});

it('marks installed capabilities ready, including ASR with either model', () => {
  const results = describeImportCapabilities(
    [
      component('ffmpeg', 'system'),
      component('yt-dlp'),
      component('local-runtime'),
      component('large-v3-turbo'),
      component('subtitle-ocr'),
      component('english-ctc'),
      component('pdf-export'),
    ],
    true,
  );
  expect(results.every(({ status }) => status === 'ready')).toBe(true);
  expect(results.find(({ id }) => id === 'local-asr')?.dependencies).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: 'small.en', status: 'missing' })]),
  );
});
