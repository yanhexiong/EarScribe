export interface WhisperTimedWord {
  text: string;
  startMs: number;
  endMs: number;
  confidence: number | null;
}

export interface TimedWordNormalization {
  words: { word: string; startMs: number; endMs: number; confidence: number | null }[];
  clippedCount: number;
  discardedCount: number;
}

function lexicalText(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase('en-US')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

export function normalizeWhisperWords(
  input: readonly WhisperTimedWord[],
  transcriptText: string,
  clipDurationMs: number,
  absoluteOffsetMs: number,
): TimedWordNormalization {
  if (
    !Number.isSafeInteger(clipDurationMs) ||
    clipDurationMs <= 0 ||
    !Number.isSafeInteger(absoluteOffsetMs) ||
    absoluteOffsetMs < 0
  )
    throw new Error('本地语音转写范围无效，无法校验词级时间戳。');

  const transcript = lexicalText(transcriptText);
  const timedText = lexicalText(input.map((word) => word.text).join(' '));
  if (!transcript || transcript !== timedText)
    throw new Error('识别文本与词级时间戳内容不一致，请重试或缩短识别范围。');

  const toleranceMs = Math.min(1000, Math.max(100, Math.round(clipDurationMs * 0.01)));
  const words: TimedWordNormalization['words'] = [];
  let clippedCount = 0;
  let discardedCount = 0;
  let previousStartMs = -1;

  input.forEach((item, index) => {
    if (!lexicalText(item.text)) {
      discardedCount += 1;
      return;
    }
    if (
      !Number.isSafeInteger(item.startMs) ||
      !Number.isSafeInteger(item.endMs) ||
      item.endMs <= item.startMs
    )
      throw new Error(`第 ${index + 1} 个识别词的时间戳无效，请重试识别。`);

    let startMs = item.startMs;
    let endMs = item.endMs;
    if (startMs < 0 && startMs >= -toleranceMs) {
      startMs = 0;
      clippedCount += 1;
    }
    if (startMs < 0 || startMs >= clipDurationMs)
      throw new Error(`第 ${index + 1} 个识别词超出音频范围，未能安全校正时间戳。`);
    if (endMs > clipDurationMs) {
      if (endMs - clipDurationMs > toleranceMs)
        throw new Error(`第 ${index + 1} 个识别词超出音频范围，未能安全校正时间戳。`);
      endMs = clipDurationMs;
      clippedCount += 1;
    }
    if (endMs <= startMs)
      throw new Error(`第 ${index + 1} 个识别词在校正后没有有效时长，请重试识别。`);
    if (startMs < previousStartMs) throw new Error('词级时间戳顺序与识别文字不一致，请重试识别。');

    const absoluteStartMs = absoluteOffsetMs + startMs;
    const absoluteEndMs = absoluteOffsetMs + endMs;
    if (!Number.isSafeInteger(absoluteStartMs) || !Number.isSafeInteger(absoluteEndMs))
      throw new Error('词级时间戳超出可用范围，请缩短识别区间后重试。');
    words.push({
      word: item.text,
      startMs: absoluteStartMs,
      endMs: absoluteEndMs,
      confidence: item.confidence,
    });
    previousStartMs = startMs;
  });

  if (!words.length) throw new Error('本地语音模型未返回可用的词级时间戳。');
  return { words, clippedCount, discardedCount };
}
