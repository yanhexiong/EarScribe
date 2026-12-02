import { describe, expect, it } from 'vitest';
import {
  defaultPlaybackLevel,
  defaultReviewLayout,
  parsePlaybackLevel,
  parseReviewLayout,
  resolveVideoWidth,
} from './review-layout';

describe('review layout preferences', () => {
  it('falls back to a height-filling video when saved data is malformed', () => {
    expect(parseReviewLayout('{')).toEqual(defaultReviewLayout);
    expect(parseReviewLayout('[]')).toEqual(defaultReviewLayout);
    expect(parseReviewLayout('{"videoWidth":"wide"}')).toEqual({ videoWidth: null });
  });

  it('clamps a saved video width to usable bounds', () => {
    expect(parseReviewLayout('{"videoWidth":5000}')).toEqual({ videoWidth: 1280 });
    expect(parseReviewLayout('{"videoWidth":20}')).toEqual({ videoWidth: 460 });
  });

  it('sizes the video column to the 16:9 frame the height allows, leaving the list its minimum', () => {
    const available = { frameHeight: 360, mainWidth: 1330, listMinimum: 480 };
    expect(resolveVideoWidth(null, available)).toEqual({ width: 640, maximum: 640 });
    expect(resolveVideoWidth(500, available)).toEqual({ width: 500, maximum: 640 });
    expect(resolveVideoWidth(900, available)).toEqual({ width: 640, maximum: 640 });
    expect(resolveVideoWidth(null, { ...available, mainWidth: 1000 })).toEqual({
      width: 520,
      maximum: 520,
    });
    expect(resolveVideoWidth(null, { frameHeight: 0, mainWidth: 0, listMinimum: 480 })).toEqual({
      width: 460,
      maximum: 460,
    });
  });
});

describe('playback level preferences', () => {
  it('keeps volume within 0–1 and defaults to full, unmuted playback', () => {
    expect(parsePlaybackLevel(null)).toEqual(defaultPlaybackLevel);
    expect(parsePlaybackLevel('{"volume":0.4,"muted":true}')).toEqual({ volume: 0.4, muted: true });
    expect(parsePlaybackLevel('{"volume":3,"muted":"yes"}')).toEqual({ volume: 1, muted: false });
    expect(parsePlaybackLevel('{"volume":-1}')).toEqual({ volume: 0, muted: false });
  });
});
