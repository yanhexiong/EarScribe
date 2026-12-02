import {
  createDefaultAudioTextAligner,
  createDefaultTextParser,
  createEchogardenAligner,
  createEnglishCtcAligner,
  RuleClozeGenerator,
  type AcousticAlignerPort,
  type AudioTextAlignerPort,
  type ClozeGeneratorPort,
  type TextParserPort,
} from '@listening/materials';
import {
  clipAudio,
  dataDirectory,
  detectAudioRegions,
  detectSpeechPauses,
  resolveMediaTool,
  resolveInferenceRoutes,
  type SubtitleOcrEngine,
} from '@listening/runtime';
import {
  createOpenAICompatibleSpeechProvider,
  createTextProvider,
  ProviderError,
  type SpeechProvider,
  type TextProvider,
} from '@listening/providers';
import type { LegacyProviderValue } from '@listening/runtime';

export type WorkerTextProviderConfig = LegacyProviderValue & {
  timeoutMs?: number;
  maxResponseBytes?: number;
};

export type WorkerSpeechProviderConfig = LegacyProviderValue & {
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxUploadBytes?: number;
  timestampMode?: 'auto' | 'word' | 'none';
};

export interface WorkerAdapters {
  parser: TextParserPort;
  aligner: AudioTextAlignerPort;
  acousticAligner: AcousticAlignerPort;
  cloze: ClozeGeneratorPort;
  speech: (config: WorkerSpeechProviderConfig) => SpeechProvider;
  text: (config: WorkerTextProviderConfig) => TextProvider;
  audioRegions: typeof detectAudioRegions;
  speechPauses: typeof detectSpeechPauses;
  clipAudio: typeof clipAudio;
  subtitleOcr?: SubtitleOcrEngine;
}

export const defaultAdapters = (dataDir = dataDirectory()): WorkerAdapters => ({
  parser: createDefaultTextParser(),
  aligner: createDefaultAudioTextAligner(),
  acousticAligner: createEnglishCtcAligner({
    dataDir,
    resolveInference: (legacy) =>
      resolveInferenceRoutes(dataDir, 'alignment', process.env.LISTENING_CTC_PYTHON ?? legacy),
    cachedOnly: process.env.LISTENING_DESKTOP === '1',
    vadReview: process.env.LISTENING_DESKTOP !== '1',
    fallback: createEchogardenAligner({
      dataDir,
      ffmpegPath: () => resolveMediaTool('ffmpeg', dataDir)?.path,
    }),
  }),
  cloze: new RuleClozeGenerator(),
  speech: (config) =>
    createOpenAICompatibleSpeechProvider({
      baseUrl: config.baseURL,
      apiKey: config.apiKey,
      model: config.model,
      timeoutMs: config.timeoutMs,
      maxResponseBytes: config.maxResponseBytes,
      maxUploadBytes: config.maxUploadBytes,
      timestampMode: config.timestampMode,
    }),
  text: (config) => {
    const protocol = config.protocol ?? 'openai-chat';
    if (protocol === 'openai-audio')
      throw new ProviderError('unsupported_capability', '语音转写服务不能用于文字功能');
    if (protocol === 'openai-speech')
      throw new ProviderError('unsupported_capability', '语音合成服务不能用于文字功能');
    return createTextProvider({
      baseUrl: config.baseURL,
      apiKey: config.apiKey,
      model: config.model,
      protocol,
      structuredOutput: config.structuredOutput ?? 'json_schema',
      timeoutMs: config.timeoutMs,
      maxResponseBytes: config.maxResponseBytes,
    });
  },
  audioRegions: detectAudioRegions,
  speechPauses: detectSpeechPauses,
  clipAudio,
});
