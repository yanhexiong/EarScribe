import type { SubtitleRegion } from '@listening/contracts';

export const subtitleRegionHandles = [
  ['nw', '左上角'],
  ['n', '上边'],
  ['ne', '右上角'],
  ['e', '右边'],
  ['se', '右下角'],
  ['s', '下边'],
  ['sw', '左下角'],
  ['w', '左边'],
] as const;
export type SubtitleRegionAction = 'move' | 'draw' | (typeof subtitleRegionHandles)[number][0];
export interface RegionPoint {
  x: number;
  y: number;
}
const bound = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** All coordinates are fractions of the displayed video frame. */
export function transformSubtitleRegion(
  initial: SubtitleRegion,
  action: SubtitleRegionAction,
  from: RegionPoint,
  to: RegionPoint,
): SubtitleRegion {
  let { left, right, top, bottom } = initial;
  const dx = to.x - from.x,
    dy = to.y - from.y;
  if (action === 'move') {
    const x = bound(dx, -left, 1 - right),
      y = bound(dy, -top, 1 - bottom);
    left += x;
    right += x;
    top += y;
    bottom += y;
  } else if (action === 'draw') {
    left = bound(Math.min(from.x, to.x), 0, 0.9);
    right = bound(Math.max(from.x, to.x), left + 0.1, 1);
    top = bound(Math.min(from.y, to.y), 0, 0.97);
    bottom = bound(Math.max(from.y, to.y), top + 0.03, 1);
  } else {
    if (action.includes('w')) left = bound(initial.left + dx, 0, right - 0.1);
    if (action.includes('e')) right = bound(initial.right + dx, left + 0.1, 1);
    if (action.includes('n')) top = bound(initial.top + dy, 0, bottom - 0.03);
    if (action.includes('s')) bottom = bound(initial.bottom + dy, top + 0.03, 1);
  }
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return { left: round(left), right: round(right), top: round(top), bottom: round(bottom) };
}
