import type { SubtitleOcrPreviewLine } from '@listening/contracts';

/** Preserve raw OCR evidence; only exclude small, unpaired background boxes. */
export function reviewChineseSubtitleLines(
  lines: SubtitleOcrPreviewLine[],
): SubtitleOcrPreviewLine[] {
  const height = (l: SubtitleOcrPreviewLine) => l.bounds!.bottom - l.bounds!.top;
  const overlap = (a: SubtitleOcrPreviewLine, b: SubtitleOcrPreviewLine) =>
    Math.max(
      0,
      Math.min(a.bounds!.right, b.bounds!.right) - Math.max(a.bounds!.left, b.bounds!.left),
    );
  const anchors = lines
    .filter(
      (l) =>
        l.language === 'zh' && l.bounds && (l.text.match(/\p{Script=Han}/gu)?.length ?? 0) >= 4,
    )
    .flatMap((zh) => {
      const en = lines.find(
        (l) =>
          l.language === 'en' &&
          l.bounds &&
          l.text.length >= 12 &&
          l.bounds.top >= zh.bounds!.bottom - 5 &&
          l.bounds.top - zh.bounds!.bottom <= height(zh) * 1.5 &&
          overlap(l, zh) >=
            Math.min(l.bounds.right - l.bounds.left, zh.bounds!.right - zh.bounds!.left) * 0.5,
      );
      return en ? [{ zh, en }] : [];
    });
  return lines.map((line) => {
    if (line.language !== 'zh') return line;
    const background =
      line.bounds &&
      anchors.some(
        ({ zh, en }) => zh !== line && height(line) < height(zh) * 0.65 && overlap(line, en) === 0,
      );
    const prefix = line.text.split(/\p{Script=Han}/u)[0]!.replace(/[^a-z0-9]/gi, '');
    const mixed = prefix.length >= 8;
    const lowConfidenceRow =
      line.bounds &&
      lines.some(
        (other) =>
          other.language === 'zh' &&
          other.bounds &&
          other.confidence != null &&
          other.confidence < 0.85 &&
          Math.min(line.bounds!.bottom, other.bounds.bottom) -
            Math.max(line.bounds!.top, other.bounds.top) >=
            Math.min(height(line), height(other)) * 0.5 &&
          Math.max(
            line.bounds!.left - other.bounds.right,
            other.bounds.left - line.bounds!.right,
            0,
          ) <=
            Math.max(height(line), height(other)) * 4,
      );

    return {
      ...line,
      ...(background ? { kept: false } : {}),
      translationEvidence: {
        useAsTranslation: !background,
        needsReview: !background && (mixed || !!lowConfidenceRow),
        reasons: background
          ? ['small_unpaired_background' as const]
          : [
              ...(mixed ? ['mixed_script_prefix' as const] : []),
              ...(lowConfidenceRow ? ['low_confidence_caption_row' as const] : []),
            ],
      },
    };
  });
}

export function isSubtitleTranslationLine(line: SubtitleOcrPreviewLine) {
  return line.language === 'zh' && line.translationEvidence?.useAsTranslation !== false;
}
