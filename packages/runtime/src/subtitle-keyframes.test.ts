import { expect, it } from 'vitest';
import jpeg from 'jpeg-js';
import { SUBTITLE_KEYFRAME_ALGORITHM, SubtitleChangeDetector } from './subtitle-keyframes.js';

it('keeps the established identity when the keyframe algorithm is unchanged', () => {
  expect(SUBTITLE_KEYFRAME_ALGORITHM).toBe('outlined-mask-local-v2');
});

function frame(blocks: number[]) {
  const width = 480,
    height = 40,
    data = Buffer.alloc(width * height * 4);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  for (const x of blocks)
    for (let y = 12; y < 28; y++)
      for (let xx = x; xx < x + 12; xx++) {
        const i = (y * width + xx) * 4;
        data[i] = data[i + 1] = data[i + 2] = 255;
      }
  return jpeg.encode({ width, height, data }, 95).data;
}
it('retains word changes, subtitle disappearance and return while reusing unchanged crops', () => {
  const detector = new SubtitleChangeDetector();
  const a = frame([20, 40, 60]),
    b = frame([20, 40, 60, 100]),
    blank = frame([]);
  expect([a, a, b, b, blank, blank, a].map((bytes) => detector.accept(bytes).changed)).toEqual([
    true,
    false,
    true,
    false,
    true,
    false,
    true,
  ]);
});

// Equal-width 5x7 glyphs prevent whole-line shifts from making the change trivial.
function caption(glyph: 'I' | 'a' | 'o', changedIndex = 0, opacity = 1) {
  const patterns = {
    I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
    a: ['00000', '01110', '00001', '01111', '10001', '10011', '01101'],
    o: ['00000', '01110', '10001', '10001', '10001', '10001', '01110'],
  };
  const width = 960,
    height = 120,
    data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = 85;
    data[i * 4 + 3] = 255;
  }
  const points: number[][] = [];
  for (let letter = 0; letter < 40; letter++) {
    const rows = patterns[letter === changedIndex ? glyph : 'o'];
    rows.forEach((row, y) =>
      [...row].forEach((pixel, x) => {
        if (pixel === '1')
          for (let dy = 0; dy < 3; dy++)
            for (let dx = 0; dx < 3; dx++)
              points.push([20 + letter * 21 + x * 3 + dx, 55 + y * 3 + dy]);
      }),
    );
  }
  const paint = (x: number, y: number, v: number) => {
    const i = (y * width + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = Math.round(85 * (1 - opacity) + v * opacity);
  };
  for (const [x, y] of points)
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) paint(x + dx, y + dy, 0);
  for (const [x, y] of points) paint(x, y, 255);
  return jpeg.encode({ width, height, data }, 95).data;
}
it.each([0, 20])('detects an I to a change at glyph %i without moving any other glyph', (index) => {
  const d = new SubtitleChangeDetector();
  d.accept(caption('I', index));
  expect(d.accept(caption('a', index)).changed).toBe(true);
});
it('detects the equal-width o to a shape change', () => {
  const d = new SubtitleChangeDetector();
  d.accept(caption('o', 20));
  expect(d.accept(caption('a', 20)).changed).toBe(true);
});
it('detects low-opacity subtitle appearance and disappearance at their sampling frames', () => {
  const d = new SubtitleChangeDetector();
  d.accept(caption('I', 0, 0));
  expect(d.accept(caption('I', 0, 0.25)).changed).toBe(true);
  d.accept(caption('I', 0, 1));
  d.accept(caption('I', 0, 0.25));
  expect(d.accept(caption('I', 0, 0)).changed).toBe(true);
});

it('sends a clear caption after its faint onset instead of reusing the faint image throughout', () => {
  const d = new SubtitleChangeDetector();
  d.accept(caption('I', 0, 0));
  expect(d.accept(caption('I', 0, 0.25)).changed).toBe(true);
  expect(d.accept(caption('I', 0, 1)).changed).toBe(true);
});
