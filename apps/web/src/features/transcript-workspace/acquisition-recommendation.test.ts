import { expect, it } from 'vitest';
import type { VideoCaptionProbeResult } from '@listening/contracts';
import { acquisitionProbeLabel, recommendAcquisition } from './acquisition-recommendation.js';

const discovered: VideoCaptionProbeResult = {
  sourceUrl: 'https://example.test/video',
  title: 'Video',
  extractor: 'test',
  extractorVersion: '1',
  requestedLanguage: 'en',
  status: 'discovered',
  diagnostic: '',
  inventory: [
    {
      language: 'en',
      trackLanguage: 'en',
      kind: 'manual',
      bucket: 'subtitles',
      formats: ['srt'],
      usable: true,
    },
  ],
  selected: {
    language: 'en',
    trackLanguage: 'en',
    kind: 'manual',
    bucket: 'subtitles',
    format: 'srt',
  },
};

it('routes available manuscript and platform subtitle tracks to import/alignment first', () => {
  expect(
    recommendAcquisition({
      hasAudio: true,
      hasVideo: true,
      hasTranscript: true,
      hasImageSubtitles: null,
      captionProbe: null,
    }),
  ).toBe('existing-text');
  expect(
    recommendAcquisition({
      hasAudio: true,
      hasVideo: true,
      hasTranscript: false,
      hasImageSubtitles: null,
      captionProbe: discovered,
    }),
  ).toBeNull();
  expect(acquisitionProbeLabel(discovered)).toContain('发现人工字幕轨');
});

it('recommends picture OCR only when sampled video frames contain subtitles', () => {
  const noCaptions = {
    ...discovered,
    status: 'no_captions' as const,
    inventory: [],
    selected: null,
  };
  expect(
    recommendAcquisition({
      hasAudio: true,
      hasVideo: true,
      hasTranscript: false,
      hasImageSubtitles: true,
      captionProbe: noCaptions,
    }),
  ).toBe('ocr');
  expect(acquisitionProbeLabel(noCaptions)).toContain('内嵌字幕');
  expect(
    recommendAcquisition({
      hasAudio: true,
      hasVideo: true,
      hasTranscript: false,
      hasImageSubtitles: false,
      captionProbe: noCaptions,
    }),
  ).toBe('speech');
});

it('uses speech recognition for audio-only sources and import instructions without audio/video', () => {
  expect(
    recommendAcquisition({
      hasAudio: true,
      hasVideo: false,
      hasTranscript: false,
      hasImageSubtitles: null,
      captionProbe: null,
    }),
  ).toBe('speech');
  expect(
    recommendAcquisition({
      hasAudio: false,
      hasVideo: false,
      hasTranscript: false,
      hasImageSubtitles: null,
      captionProbe: null,
    }),
  ).toBe('existing-text');
});
