import { readFile, unlink } from 'node:fs/promises';
import { saveSpeechPerformance } from '@listening/runtime';
import type { StoredMedia } from '@listening/runtime';
import { ProviderError, type SpeechProvider } from '@listening/providers';
import { withJobAbort } from './job-abort.js';

/** One paid request, with clip cleanup and job cancellation kept outside the runner. */
export async function transcribeAudioChunk(input: {
  dir: string;
  media: StoredMedia;
  startMs: number;
  endMs: number;
  language: string;
  model: string;
  provider: SpeechProvider;
  clipAudio: (
    dir: string,
    media: StoredMedia,
    startMs: number,
    endMs: number,
  ) => Promise<{ path: string; offsetMs: number }>;
  assertActive: () => void;
}) {
  const clip = await input.clipAudio(input.dir, input.media, input.startMs, input.endMs);
  try {
    const started = performance.now();
    const result = await withJobAbort(input.assertActive, async (signal) =>
      input.provider.transcribe({
        audio: await readFile(clip.path),
        filename: 'segment.mp3',
        contentType: 'audio/mpeg',
        ...(input.language === 'auto' ? {} : { language: input.language }),
        signal,
      }),
    );
    await saveSpeechPerformance(
      input.dir,
      input.model,
      performance.now() - started,
      input.endMs - input.startMs,
    ).catch(() => {});
    return result;
  } catch (error) {
    if (error instanceof ProviderError)
      throw new ProviderError(error.kind, speechFailureMessage(error), {
        status: error.status,
        retryable: error.retryable,
        requestId: error.requestId,
        retryAfterMs: error.retryAfterMs,
      });
    throw error;
  } finally {
    await unlink(clip.path).catch(() => {});
  }
}

export function speechFailureMessage(error: ProviderError): string {
  if (error.status === 402)
    return '语音服务账户额度不足或付费状态受限（HTTP 402），请在服务商后台检查额度和账单，或改用本地画面字幕识别。';
  if (error.status === 401 || error.status === 403)
    return '语音服务认证失败，请前往设置检查密钥和模型权限。';
  if (error.kind === 'configuration') return '语音转写未配置，请前往设置检查语音模型。';
  if (error.kind === 'timeout') return '语音服务响应超时，请稍后重试或缩短转写范围。';
  if (error.kind === 'invalid_response')
    return '语音服务返回格式不正确，请检查模型是否支持音频转写。';
  return (
    '语音服务暂时不可用' +
    (error.status ? '（HTTP ' + error.status + '）' : '') +
    '，请检查服务连接，或改用本地画面字幕识别。'
  );
}
