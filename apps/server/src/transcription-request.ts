import { DomainError } from '@listening/domain';
import { HttpFailure } from './http-failure.js';
import { featureModelStatus, mediaTool, type Runtime } from '@listening/runtime';
import type { Material } from '@listening/contracts';

export function validateTranscriptionRequest(
  runtime: Runtime,
  material: Material,
  input: { transcribe?: boolean; startMs?: number; endMs?: number },
) {
  if (!input.transcribe) return;
  if (!material.mediaId || !material.durationMs)
    throw new DomainError('validation_error', '请先添加音频，再开始语音转写。');
  const startMs = input.startMs ?? 0;
  const endMs = input.endMs ?? material.durationMs;
  if (
    !Number.isSafeInteger(startMs) ||
    !Number.isSafeInteger(endMs) ||
    startMs < 0 ||
    endMs <= startMs ||
    endMs > material.durationMs
  )
    throw new DomainError('validation_error', '转写范围超出音频时长，请重新选择开始和结束时间。');
  const speech = featureModelStatus(runtime.dir, 'speech');
  if (!speech.configured)
    throw new HttpFailure(422, '语音转写未配置，请前往设置填写语音服务，或改用本地画面字幕识别。');
  if (runtime.desktop) mediaTool('ffmpeg', runtime.dir);
}
