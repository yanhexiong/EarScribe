export interface ErrorContextExcerpt {
  before: string;
  target: string;
  after: string;
  hasLeadingEllipsis: boolean;
  hasTrailingEllipsis: boolean;
}

export function errorContextExcerpt(
  text: string,
  startOffset: number,
  endOffset: number,
  fallbackTarget: string,
  radius = 22,
): ErrorContextExcerpt {
  const start = clampOffset(startOffset, text.length);
  const end = clampOffset(endOffset, text.length);
  let targetStart = start;
  let targetEnd = end;
  const offsetTarget = text.slice(targetStart, targetEnd).trim();

  if (
    targetEnd <= targetStart ||
    !offsetTarget ||
    (fallbackTarget &&
      offsetTarget.toLocaleLowerCase() !== fallbackTarget.trim().toLocaleLowerCase())
  ) {
    const fallbackStart = fallbackTarget ? text.indexOf(fallbackTarget) : -1;
    if (fallbackStart >= 0) {
      targetStart = fallbackStart;
      targetEnd = fallbackStart + fallbackTarget.length;
    } else {
      targetEnd = targetStart;
    }
  }

  const from = Math.max(0, targetStart - radius);
  const to = Math.min(text.length, targetEnd + radius);
  return {
    before: text.slice(from, targetStart),
    target: text.slice(targetStart, targetEnd) || fallbackTarget,
    after: text.slice(targetEnd, to),
    hasLeadingEllipsis: from > 0,
    hasTrailingEllipsis: to < text.length,
  };
}

function clampOffset(value: number, length: number) {
  return Math.max(0, Math.min(length, Math.trunc(value)));
}
