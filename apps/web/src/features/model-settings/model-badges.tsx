import {
  CircleHelp,
  Film,
  Image,
  Layers3,
  ListOrdered,
  Mic,
  ScanEye,
  Type,
  Volume2,
} from 'lucide-react';
import type {
  FetchedModelCategory,
  ModelProviderProtocol,
  ModelRecord,
} from '@listening/contracts';
import { useCopy } from '../../i18n/context';
import { protocolInfo, protocolShortNames } from './model-catalog';

export const categoryCopy = {
  text: ['文本', 'Text'],
  multimodal: ['多模态', 'Multimodal'],
  asr: ['语音转写', 'Transcription'],
  tts: ['语音合成 (TTS)', 'Text-to-speech'],
  embedding: ['向量嵌入', 'Embedding'],
  rerank: ['重排', 'Reranking'],
  image_gen: ['图像生成', 'Image generation'],
  video_gen: ['视频生成', 'Video generation'],
  unknown: ['待确认', 'Needs review'],
} as const satisfies Record<FetchedModelCategory, readonly [string, string]>;

const categoryIcons = {
  text: Type,
  multimodal: ScanEye,
  asr: Mic,
  tts: Volume2,
  embedding: Layers3,
  rerank: ListOrdered,
  image_gen: Image,
  video_gen: Film,
  unknown: CircleHelp,
} satisfies Record<FetchedModelCategory, typeof Type>;

export function savedModelCategory(
  protocol: ModelProviderProtocol,
  model: ModelRecord,
): FetchedModelCategory {
  if (protocol === 'openai-audio') return model.capabilities.includes('speech') ? 'asr' : 'unknown';
  if (protocol === 'openai-speech') return model.capabilities.includes('tts') ? 'tts' : 'unknown';
  if (model.capabilities.includes('vision')) return 'multimodal';
  return model.capabilities.includes('text') ? 'text' : 'unknown';
}

export function ModelBadge({
  category,
  protocol,
}: {
  category: FetchedModelCategory;
  protocol?: ModelProviderProtocol;
}) {
  const t = useCopy();
  const Icon = categoryIcons[category];
  const [zh, en] = categoryCopy[category];
  return (
    <span className="model-category" data-category={category}>
      <Icon size={13} aria-hidden="true" />
      {t(zh, en)}
      {protocol ? ' · ' + protocolShortNames[protocol] : null}
    </span>
  );
}

export function ModelProtocolBadge({ protocol }: { protocol: ModelProviderProtocol }) {
  return <span className="model-wire-protocol">{protocolInfo(protocol).name}</span>;
}
