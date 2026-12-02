import jpeg from 'jpeg-js';
export const SUBTITLE_KEYFRAME_ALGORITHM = 'outlined-mask-local-v2';
const WIDTH = 480,
  HEIGHT = 40;
export interface SubtitleSignature {
  mask: Uint8Array;
  dilation: Uint8Array;
  count: number;
  gray: Uint8Array;
  textBrightness: number;
}
export function subtitleSignature(bytes: Buffer): SubtitleSignature {
  const decoded = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
  const { width: w, height: h, data } = decoded;
  const gray = new Uint8Array(w * h),
    mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++)
    gray[i] = Math.round(
      0.299 * data[i * 4]! + 0.587 * data[i * 4 + 1]! + 0.114 * data[i * 4 + 2]!,
    );
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x,
        r = data[i * 4]!,
        g = data[i * 4 + 1]!,
        b = data[i * 4 + 2]!;
      if (gray[i]! <= 110 || Math.max(r, g, b) - Math.min(r, g, b) >= 65) continue;
      search: for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++) {
          const yy = y + dy,
            xx = x + dx;
          if (
            yy >= 0 &&
            yy < h &&
            xx >= 0 &&
            xx < w &&
            gray[yy * w + xx]! < 90 &&
            gray[i]! - gray[yy * w + xx]! >= 45
          ) {
            mask[i] = 1;
            break search;
          }
        }
    }
  const small = new Uint8Array(WIDTH * HEIGHT),
    smallGray = new Uint8Array(WIDTH * HEIGHT);
  const sx = w / WIDTH,
    sy = h / HEIGHT;
  let count = 0;
  for (let y = 0; y < HEIGHT; y++)
    for (let x = 0; x < WIDTH; x++) {
      const x0 = x * sx,
        x1 = (x + 1) * sx,
        y0 = y * sy,
        y1 = (y + 1) * sy;
      let sum = 0,
        lum = 0;
      for (let yy = Math.floor(y0); yy < Math.ceil(y1) && yy < h; yy++)
        for (let xx = Math.floor(x0); xx < Math.ceil(x1) && xx < w; xx++) {
          const weight =
            (Math.min(x1, xx + 1) - Math.max(x0, xx)) * (Math.min(y1, yy + 1) - Math.max(y0, yy));
          sum += mask[yy * w + xx]! * weight;
          lum += gray[yy * w + xx]! * weight;
        }
      const index = y * WIDTH + x;
      small[index] = Number(sum / (sx * sy) > 0.2);
      count += small[index]!;
      smallGray[index] = Math.round(lum / (sx * sy));
    }
  const dilation = new Uint8Array(small.length);
  for (let y = 0; y < HEIGHT; y++)
    for (let x = 0; x < WIDTH; x++) {
      if (!small[y * WIDTH + x]) continue;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const yy = y + dy,
            xx = x + dx;
          if (yy >= 0 && yy < HEIGHT && xx >= 0 && xx < WIDTH) dilation[yy * WIDTH + xx] = 1;
        }
    }
  const textBrightness = count
    ? smallGray.reduce((sum, value, i) => sum + (small[i] ? value : 0), 0) / count
    : 0;
  return { mask: small, dilation, count, gray: smallGray, textBrightness };
}
export function subtitleDifference(a: SubtitleSignature, b: SubtitleSignature): number {
  // When no outlined text is detectable, retain ordinary grayscale changes instead of assuming blank.
  if (a.count < 20 && b.count < 20) {
    let sum = 0;
    for (let i = 0; i < a.gray.length; i++) sum += Math.abs(a.gray[i]! - b.gray[i]!);
    return sum / (a.gray.length * 255);
  }
  let ab = 0,
    ba = 0;
  for (let i = 0; i < a.mask.length; i++) {
    if (a.mask[i] && !b.dilation[i]) ab++;
    if (b.mask[i] && !a.dilation[i]) ba++;
  }
  return Math.max(ab / Math.max(1, a.count), ba / Math.max(1, b.count));
}
export class SubtitleChangeDetector {
  private reference: SubtitleSignature | undefined;
  constructor(readonly threshold = 0.03) {}
  accept(bytes: Buffer) {
    const next = subtitleSignature(bytes);
    const difference = this.reference ? subtitleDifference(this.reference, next) : 1;
    const localDifference = this.reference ? subtitleLocalDifference(this.reference, next) : 1;
    // A faint first frame preserves onset timing, but send a clearer frame too
    // when the same glyphs finish fading in. Otherwise OCR only sees the faint image.
    const brightnessChanged =
      this.reference &&
      this.reference.count >= 20 &&
      next.count >= 20 &&
      Math.abs(next.textBrightness - this.reference.textBrightness) > 25;
    const changed =
      !this.reference ||
      difference > this.threshold ||
      localDifference > 0.15 ||
      Boolean(brightnessChanged);
    if (changed) this.reference = next;
    return { changed, difference, localDifference };
  }
}

/** Local binary difference catches one changed glyph inside an otherwise long subtitle.
 * Restrict to populated horizontal text bands; global dilation alone erases small glyph changes.
 */
export function subtitleLocalDifference(a: SubtitleSignature, b: SubtitleSignature): number {
  let maximum = 0;
  const textAreas = subtitleTextAreas(a, b);
  for (let y = 0; y <= HEIGHT - 8; y += 4) {
    let occupiedColumns = 0;
    for (let x = 0; x < WIDTH; x++) {
      let occupied = false;
      for (let yy = y; yy < y + 8; yy++)
        if (a.mask[yy * WIDTH + x] || b.mask[yy * WIDTH + x]) {
          occupied = true;
          break;
        }
      if (occupied) occupiedColumns++;
    }
    if (occupiedColumns < 72) continue;
    for (let x = 0; x <= WIDTH - 24; x += 12) {
      if (
        !textAreas.some(
          (box) => x + 24 > box.left && x < box.right && y + 8 > box.top && y < box.bottom,
        )
      )
        continue;
      let union = 0,
        difference = 0,
        countA = 0,
        countB = 0,
        grayDifference = 0;
      for (let yy = y; yy < y + 8; yy++)
        for (let xx = x; xx < x + 24; xx++) {
          const av = a.mask[yy * WIDTH + xx]!,
            bv = b.mask[yy * WIDTH + xx]!;
          if (av || bv) union++;
          countA += av;
          countB += bv;
          if (av !== bv) {
            difference++;
            grayDifference += Math.abs(a.gray[yy * WIDTH + xx]! - b.gray[yy * WIDTH + xx]!);
          }
        }
      if (
        union >= 12 &&
        countA >= 8 &&
        countB >= 8 &&
        difference >= 4 &&
        grayDifference / difference >= 32
      )
        maximum = Math.max(maximum, difference / union);
    }
  }
  return maximum;
}

/** Horizontal morphological closing followed by connected-component text-band bounds. */
function subtitleTextAreas(a: SubtitleSignature, b: SubtitleSignature) {
  const closed = new Uint8Array(a.mask.length);
  for (let y = 0; y < HEIGHT; y++) {
    let previous = -100;
    for (let x = 0; x < WIDTH; x++)
      if (a.mask[y * WIDTH + x] || b.mask[y * WIDTH + x]) {
        closed[y * WIDTH + x] = 1;
        if (x - previous <= 9) for (let xx = previous + 1; xx < x; xx++) closed[y * WIDTH + xx] = 1;
        previous = x;
      }
  }
  const seen = new Uint8Array(closed.length);
  const boxes: { left: number; right: number; top: number; bottom: number }[] = [];
  for (let i = 0; i < closed.length; i++) {
    if (!closed[i] || seen[i]) continue;
    const pending = [i];
    seen[i] = 1;
    let left = WIDTH,
      right = 0,
      top = HEIGHT,
      bottom = 0,
      count = 0;
    while (pending.length) {
      const at = pending.pop()!,
        x = at % WIDTH,
        y = Math.floor(at / WIDTH);
      count++;
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + 1);
      for (const next of [
        x > 0 ? at - 1 : -1,
        x + 1 < WIDTH ? at + 1 : -1,
        y > 0 ? at - WIDTH : -1,
        y + 1 < HEIGHT ? at + WIDTH : -1,
      ])
        if (next >= 0 && closed[next] && !seen[next]) {
          seen[next] = 1;
          pending.push(next);
        }
    }
    if (
      right - left >= 60 &&
      bottom - top >= 3 &&
      bottom - top <= 14 &&
      count / ((right - left) * (bottom - top)) >= 0.12
    )
      boxes.push({
        left: Math.max(0, left - 24),
        right: Math.min(WIDTH, right + 24),
        top: Math.max(0, top - 4),
        bottom: Math.min(HEIGHT, bottom + 4),
      });
  }
  return boxes;
}
