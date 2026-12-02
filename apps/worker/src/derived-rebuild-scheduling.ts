const targetBatchDurationMs = 30;
const minimumBatchSize = 1;
const maximumBatchSize = 50;
const batchAdjustmentMinimum = 0.5;
const batchAdjustmentMaximum = 1.25;
const writerYieldFraction = 0.1;
const minimumWriterYieldMs = 5;
const maximumWriterYieldMs = 20;
export const derivedProgressIntervalMs = 1000;

export function nextDerivedBatchSize(currentSize: number, transactionMs: number): number {
  const safeDuration = Number.isFinite(transactionMs) ? Math.max(transactionMs, 1) : 1;
  const ratio = targetBatchDurationMs / safeDuration;
  const adjustment = Math.max(batchAdjustmentMinimum, Math.min(batchAdjustmentMaximum, ratio));
  const adjustedSize = currentSize * adjustment;
  const roundedSize = adjustment > 1 ? Math.ceil(adjustedSize) : Math.floor(adjustedSize);
  return Math.max(minimumBatchSize, Math.min(maximumBatchSize, roundedSize));
}

export function derivedWriterYieldMs(transactionMs: number): number {
  const safeDuration = Number.isFinite(transactionMs) ? Math.max(transactionMs, 0) : 0;
  return Math.max(
    minimumWriterYieldMs,
    Math.min(maximumWriterYieldMs, Math.ceil(safeDuration * writerYieldFraction)),
  );
}

export function shouldReportDerivedProgress(
  lastReportedAt: number | undefined,
  now: number,
  isComplete: boolean,
): boolean {
  return (
    isComplete || lastReportedAt === undefined || now - lastReportedAt >= derivedProgressIntervalMs
  );
}
