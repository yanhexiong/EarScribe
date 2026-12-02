import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { SubtitleOcrEngineKind, SubtitleOcrPerformance } from '@listening/contracts';
import {
  resolveLocalOcrCpuLayout,
  resolveLocalOcrFramePipelineCpuLayout,
} from './local-ocr-environment.js';

export function decodeOcrPerformance(value: unknown): SubtitleOcrPerformance | null {
  if (!isRecord(value)) return null;
  const { engine, secondsPerFrame, skipRatio, sampledFrames, observedAt } = value;
  if (
    (engine !== 'local_bilingual' && engine !== 'local_english' && engine !== 'api') ||
    typeof secondsPerFrame !== 'number' ||
    !Number.isFinite(secondsPerFrame) ||
    secondsPerFrame <= 0 ||
    typeof skipRatio !== 'number' ||
    !Number.isFinite(skipRatio) ||
    skipRatio < 0 ||
    skipRatio > 1 ||
    typeof sampledFrames !== 'number' ||
    !Number.isSafeInteger(sampledFrames) ||
    sampledFrames < 1 ||
    typeof observedAt !== 'string' ||
    !Number.isFinite(Date.parse(observedAt))
  )
    return null;
  return { engine, secondsPerFrame, skipRatio, sampledFrames, observedAt };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function filename(dir: string, engine: SubtitleOcrEngineKind) {
  if (engine === 'api') return join(dir, 'ocr-performance', engine + '.json');
  if (engine === 'local_bilingual' && (process.env.LISTENING_OCR_DEVICE ?? 'cpu') === 'cpu') {
    const cpu = resolveLocalOcrFramePipelineCpuLayout();
    const signature = `cpu-v4-b${cpu.totalBudget}-d${cpu.decodeThreads}-w${cpu.workers}-t${cpu.intraThreads}`;
    return join(dir, 'ocr-performance', `${engine}-${signature}.json`);
  }
  const cpu = resolveLocalOcrCpuLayout();
  const signature = `cpu-v3-b${cpu.budget}-w${cpu.workers}-t${cpu.intraThreads}`;
  return join(dir, 'ocr-performance', `${engine}-${signature}.json`);
}

/** Calibration is measured runtime data, independent of learner-state storage. */
export async function saveSubtitleOcrPerformance(dir: string, value: SubtitleOcrPerformance) {
  const decoded = decodeOcrPerformance(value);
  if (!decoded) throw new Error('字幕识别耗时测量数据无效');
  await mkdir(join(dir, 'ocr-performance'), { recursive: true, mode: 0o700 });
  const temporary = filename(dir, decoded.engine) + '.' + randomUUID() + '.tmp';
  await writeFile(temporary, JSON.stringify(decoded), { mode: 0o600 });
  await rename(temporary, filename(dir, decoded.engine));
}

export async function readSubtitleOcrPerformance(
  dir: string,
  engine: SubtitleOcrEngineKind = 'local_bilingual',
) {
  try {
    const value: unknown = JSON.parse(await readFile(filename(dir, engine), 'utf8'));
    const result = decodeOcrPerformance(value);
    return result?.engine === engine ? result : null;
  } catch {
    return null;
  }
}
