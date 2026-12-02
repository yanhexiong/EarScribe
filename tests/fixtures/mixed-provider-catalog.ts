export const siliconFlowModelIds = [
  'deepseek-ai/DeepSeek-V3',
  'Qwen/Qwen2.5-VL-72B-Instruct',
  'FunAudioLLM/SenseVoiceSmall',
  'FunAudioLLM/CosyVoice2-0.5B',
  'BAAI/bge-m3',
  'BAAI/bge-reranker-v2-m3',
  'black-forest-labs/FLUX.1-schnell',
  'Wan-AI/Wan2.2-T2V-A14B',
] as const;

export const siliconFlowCatalog = {
  object: 'list',
  data: siliconFlowModelIds.map((id) => ({ id, object: 'model' })),
};
