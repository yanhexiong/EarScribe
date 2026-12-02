import type {
  FetchedModelCategory,
  FetchedModelReason,
  FetchedModelRecord,
  ModelProviderProtocol,
} from '@listening/contracts';

const declaredCategories = new Map<string, FetchedModelCategory>([
  ['asr', 'asr'],
  ['stt', 'asr'],
  ['speech-to-text', 'asr'],
  ['automatic-speech-recognition', 'asr'],
  ['transcription', 'asr'],
  ['audio-transcription', 'asr'],
  ['audio-transcriptions', 'asr'],
  ['speech-recognition', 'asr'],
  ['tts', 'tts'],
  ['text-to-speech', 'tts'],
  ['speech-synthesis', 'tts'],
  ['text-to-audio', 'tts'],
  ['embedding', 'embedding'],
  ['embeddings', 'embedding'],
  ['text-embedding', 'embedding'],
  ['embed-content', 'embedding'],
  ['feature-extraction', 'embedding'],
  ['sentence-similarity', 'embedding'],
  ['rerank', 'rerank'],
  ['reranker', 'rerank'],
  ['reranking', 'rerank'],
  ['image-gen', 'image_gen'],
  ['image-generation', 'image_gen'],
  ['text-to-image', 'image_gen'],
  ['image-to-image', 'image_gen'],
  ['video-gen', 'video_gen'],
  ['video-generation', 'video_gen'],
  ['text-to-video', 'video_gen'],
  ['image-to-video', 'video_gen'],
  ['multimodal', 'multimodal'],
  ['vision', 'multimodal'],
  ['vision-language', 'multimodal'],
  ['vqa', 'multimodal'],
  ['visual-question-answering', 'multimodal'],
  ['image-text-to-text', 'multimodal'],
  ['image-to-text', 'multimodal'],
  ['chat', 'text'],
  ['text', 'text'],
  ['llm', 'text'],
  ['text-generation', 'text'],
  ['conversational', 'text'],
]);

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value))
    return value as Record<string, unknown>;
}

function terms(value: unknown): string[] {
  const values: unknown[] = Array.isArray(value) ? value : [value];
  return values
    .flatMap((item) => (typeof item === 'string' ? item.split(/[,+]/u) : []))
    .map((term) =>
      term
        .trim()
        .replace(/([a-z])([A-Z])/gu, '$1-$2')
        .toLowerCase()
        .replace(/[\s_]+/gu, '-'),
    );
}

function metadataCategory(item: Record<string, unknown>): FetchedModelCategory | undefined {
  const capabilities = record(item.capabilities);
  const flags = capabilities
    ? Object.entries(capabilities).flatMap(([key, enabled]) => (enabled === true ? terms(key) : []))
    : terms(item.capabilities);
  const kinds = [
    item.sub_type,
    item.subtype,
    item.task,
    item.pipeline_tag,
    item.type,
    item.supportedGenerationMethods,
  ]
    .flatMap(terms)
    .concat(flags)
    .map((kind) => declaredCategories.get(kind));
  const task = kinds.find((kind) => kind && kind !== 'text' && kind !== 'multimodal');
  if (task) return task;

  const architecture = record(item.architecture);
  const [modalityInput, modalityOutput] =
    typeof architecture?.modality === 'string' ? architecture.modality.split('->') : [];
  const input = [architecture?.input_modalities, item.input_modalities, modalityInput].flatMap(
    terms,
  );
  const output = [architecture?.output_modalities, item.output_modalities, modalityOutput].flatMap(
    terms,
  );
  const textOut = output.includes('text');
  const audioIn = input.includes('audio') || input.includes('speech');
  if (output.some((mode) => ['embedding', 'embeddings', 'vector'].includes(mode)))
    return 'embedding';
  if (!textOut && output.includes('video')) return 'video_gen';
  if (!textOut && output.includes('image')) return 'image_gen';
  if (!textOut && input.includes('text') && (output.includes('audio') || output.includes('speech')))
    return 'tts';
  if (textOut && audioIn && !input.includes('text') && !input.includes('image')) return 'asr';
  if (input.includes('image') || flags.includes('image') || kinds.includes('multimodal'))
    return 'multimodal';
  if (textOut || kinds.includes('text')) return 'text';
  const mediaType = terms(item.type);
  if (mediaType.includes('image')) return 'image_gen';
  if (mediaType.includes('video')) return 'video_gen';
}

// Examine both the model name and organization-qualified ID before dialogue prefixes.
const specializedNames: readonly [FetchedModelCategory, RegExp][] = [
  [
    'asr',
    /sensevoice|telespeech|whisper|paraformer|funasr|(?:^|[/._:-])(?:asr|stt|transcribe|transcription|speech-to-text)(?:$|[/._:-])/u,
  ],
  [
    'tts',
    /cosyvoice|moss[-_]?tts|index[-_]?tts|fish[-_]?speech|^fishaudio\/(?:s1|fish|openaudio)|openaudio[-_]?s1|gpt[-_]?sovits|sovits|f5[-_]?tts|spark[-_]?tts|mega[-_]?tts|chattts|kokoro|orpheus|melo[-_]?tts|xtts|parler[-_]?tts|piper|(?:^|\/)bark(?:$|[-_])|vits|chatterbox|zonos|oute[-_]?tts|voxcpm|zipvoice|fire[-_]?red[-_]?tts|vibevoice|higgs[-_]?audio|(?:^|\/)dia-\d|kani[-_]?tts|playai[-_]?tts/u,
  ],
  [
    'tts',
    /qwen\d*[-_.]?tts|glm[-_.]?tts|cogtts|step[-_.]?(?:audio[-_.]?)?tts|doubao[-_.]?tts|seed[-_.]?tts|volcano[-_.]?tts|sambert|(?:^|[/._:-])speech-(?:01|02|2\.\d)|minimax[-_.]?speech|^eleven[_-]|(?:^|\/)sonic-\d|(?:^|[/._:-])(?:tts|text-to-speech|speech-synthesis)(?:$|[/._:-]|\d)/u,
  ],
  ['rerank', /rerank/u],
  [
    'embedding',
    /embedding|(?:^|[._:-])embed(?:$|[._:-])|^(?:bge-(?:m3|large|base|small)|gte-|e5-|m3e-|nomic-embed|voyage-)/u,
  ],
  [
    'image_gen',
    /(?:^|[._:-])(?:flux\d*|stable-diffusion|sdxl|sd3|kolors|dall-e|gpt-image|imagen\d*|seedream|qwen-image|text-to-image|t2i)(?:$|[._:-])|^gemini-.+[-.]image(?:$|[-.])/u,
  ],
  [
    'video_gen',
    /^(?:wan[-_]?2|cogvideo|hunyuan[-_]?video|kling|veo\d*)|(?:^|[._:-])(?:svd|text-to-video|image-to-video|t2v|i2v)(?:$|[._:-])/u,
  ],
];
const specializedEndpoint =
  /(?:^|[._:-])(?:realtime|live|moderation|audio-preview)(?:$|[._:-])|^gpt-3\.5-turbo-instruct/u;
const visionName =
  /(?:^|[._:-])(?:vl|vision|omni)(?:$|[._:-])|^(?:internvl|minicpm[-_.]?v|glm-4(?:\.\d+)?v|qvq|deepseek-vl|pixtral|llava|step-1v|gpt-4o|gpt-4\.1|gpt-5|claude-3|claude-4|claude-sonnet|claude-opus|claude-haiku|gemini-)/u;
const dialogueName =
  /^(?:deepseek|qwen|llama|mistral|mixtral|ministral|glm|yi[-_.:]|kimi|moonshot|doubao|minimax|gemma|gpt-|claude-|o[134](?:$|[._:-]))|(?:^|[._:-])(?:chat|instruct)(?:$|[._:-])/u;

function nameCategory(fullId: string, name: string): FetchedModelCategory {
  const specialized = specializedNames.find(
    ([, pattern]) => pattern.test(fullId) || pattern.test(name),
  );
  if (specialized) return specialized[0];
  if (visionName.test(name)) return 'multimodal';
  return dialogueName.test(name) ? 'text' : 'unknown';
}

function classifyModel(
  item: Record<string, unknown>,
  id: string,
  defaultProtocol: ModelProviderProtocol,
): Omit<FetchedModelRecord, 'id' | 'label'> {
  const fullId = id.toLowerCase();
  const name = fullId.split('/').at(-1) ?? '';
  if (specializedEndpoint.test(name))
    return {
      category: 'unknown',
      reason: 'specialized_endpoint',
      inferred: true,
      supported: true,
      capabilities: [],
    };
  const metadata = metadataCategory(item);
  const category = metadata ?? nameCategory(fullId, name);
  const reason: FetchedModelReason = metadata
    ? 'catalog_metadata'
    : category === 'unknown'
      ? 'needs_review'
      : 'model_id';
  const common = { category, reason, inferred: true };
  const textProtocol =
    defaultProtocol === 'openai-audio' || defaultProtocol === 'openai-speech'
      ? 'openai-chat'
      : defaultProtocol;
  switch (category) {
    case 'asr':
      return { ...common, supported: true, protocol: 'openai-audio', capabilities: ['speech'] };
    case 'tts':
      return {
        ...common,
        supported: true,
        protocol: 'openai-speech',
        capabilities: ['tts'],
        ...(fullId.includes('cosyvoice') ? { voice: `${id}:alex` } : {}),
      };
    case 'multimodal':
      return {
        ...common,
        supported: true,
        protocol: textProtocol,
        capabilities: ['text', 'vision'],
      };
    case 'text':
      return { ...common, supported: true, protocol: textProtocol, capabilities: ['text'] };
    case 'unknown':
      return { ...common, supported: true, capabilities: [] };
    default:
      return { ...common, supported: false, capabilities: [] };
  }
}

export function modelCatalogEntries(value: unknown): Record<string, unknown>[] {
  const catalog = record(value);
  const entries: unknown[] = Array.isArray(catalog?.data)
    ? catalog.data
    : Array.isArray(catalog?.models)
      ? catalog.models
      : [];
  return entries.flatMap((entry) => {
    const item = record(entry);
    return item ? [item] : [];
  });
}

export function catalogModelId(item: Record<string, unknown>): string | undefined {
  const rawId =
    item.id ??
    item.model ??
    (typeof item.name === 'string' ? item.name.replace(/^models\//u, '') : undefined);
  return typeof rawId === 'string' ? rawId.trim() : undefined;
}

export function classifyModelCatalog(
  value: unknown,
  defaultProtocol: ModelProviderProtocol,
  secrets: readonly string[] = [],
): FetchedModelRecord[] {
  const containsSecret = (value: string) =>
    secrets.some((secret) => secret.length > 0 && value.includes(secret));
  const models = new Map<string, FetchedModelRecord>();
  for (const item of modelCatalogEntries(value)) {
    const name = typeof item.name === 'string' ? item.name : undefined;
    const id = catalogModelId(item);
    const rawLabel =
      item.display_name ?? item.displayName ?? item.label ?? (item.id ? name : undefined);
    const label = typeof rawLabel === 'string' ? rawLabel.trim() : '';
    if (!id || id.length > 200 || models.has(id) || containsSecret(id) || containsSecret(label))
      continue;
    models.set(id, {
      id,
      ...(label && label !== id ? { label: label.slice(0, 200) } : {}),
      ...classifyModel(item, id, defaultProtocol),
    });
  }
  return [...models.values()];
}
