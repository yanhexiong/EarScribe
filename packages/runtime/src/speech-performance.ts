import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { resolveLocalOcrCpuLayout } from './local-ocr-environment.js';

function filename(model: string) {
  return model.startsWith('local:')
    ? `speech-${createHash('sha256').update(model).digest('hex').slice(0, 16)}-cpu${resolveLocalOcrCpuLayout().budget}.json`
    : 'speech.json';
}

interface SpeechPerformance {
  model: string;
  secondsPerAudioSecond: number;
}
function decode(value: unknown): SpeechPerformance | null {
  if (
    !value ||
    typeof value !== 'object' ||
    !('model' in value) ||
    !('secondsPerAudioSecond' in value)
  )
    return null;
  const { model, secondsPerAudioSecond } = value;
  return typeof model === 'string' &&
    typeof secondsPerAudioSecond === 'number' &&
    Number.isFinite(secondsPerAudioSecond) &&
    secondsPerAudioSecond > 0
    ? { model, secondsPerAudioSecond }
    : null;
}
export async function readSpeechPerformance(dir: string, model: string): Promise<number | null> {
  try {
    const value: unknown = JSON.parse(
      await readFile(join(dir, 'recognition-performance', filename(model)), 'utf8'),
    );
    const result = decode(value);
    return result?.model === model ? result.secondsPerAudioSecond : null;
  } catch {
    return null;
  }
}
export async function saveSpeechPerformance(
  dir: string,
  model: string,
  elapsedMs: number,
  audioMs: number,
) {
  const value = decode({ model, secondsPerAudioSecond: elapsedMs / audioMs });
  if (!value) return;
  const directory = join(dir, 'recognition-performance');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, randomUUID() + '.tmp');
  await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
  await rename(temporary, join(directory, filename(model)));
}
