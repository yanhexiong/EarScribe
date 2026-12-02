import { describe, expect, it } from 'vitest';
import { audioSkipTarget } from './audio-playback.js';
import type { AudioRegion } from '@listening/contracts';
const r = (startMs: number, endMs: number, action: 'skip' | 'keep' = 'skip'): AudioRegion => ({
  id: `${startMs}`,
  startMs,
  endMs,
  action,
  kind: 'silence',
  origin: 'detected',
  label: null,
});
describe('playback policies on original timestamps', () => {
  it('jumps through overlapping and adjacent skip ranges but preserves cue ends', () => {
    expect(audioSkipTarget([r(1000, 5000), r(4000, 6000), r(6000, 8000)], 2000, 7000)).toBe(7000);
    expect(audioSkipTarget([r(1000, 5000)], 5000, 9000)).toBeNull();
    expect(audioSkipTarget([r(1000, 5000)], 0, 9000)).toBeNull();
  });
  it('lets explicit kept material override automatic silence, even in the middle', () => {
    const ranges = [r(1000, 9000), r(3000, 4000, 'keep')];
    expect(audioSkipTarget(ranges, 1500, 10000)).toBe(3000);
    expect(audioSkipTarget(ranges, 3500, 10000)).toBeNull();
    expect(audioSkipTarget(ranges, 4000, 10000)).toBe(9000);
  });
  it('does not infer skips from missing subtitles or affect unmarked audio', () => {
    expect(audioSkipTarget([], 0, 600000)).toBeNull();
    expect(audioSkipTarget([r(0, 5000, 'keep')], 0, 600000)).toBeNull();
  });
});
