import { browserStorage } from '../platform/storage';

const sentenceModeKey = 'listening.dictation.sentenceMode';

export function readSentenceMode() {
  return browserStorage.get(sentenceModeKey) === '1';
}

export function writeSentenceMode(enabled: boolean): void {
  browserStorage.set(sentenceModeKey, enabled ? '1' : '0');
}

export function reviewBatchOptions(current: number): number[] {
  return [...new Set([10, 15, 20, 30, 50, current])].sort((a, b) => a - b);
}
