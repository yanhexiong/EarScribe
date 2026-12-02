import type { ProviderSaveInput } from './model-settings-api';

export interface ProviderPreset extends Omit<ProviderSaveInput, 'apiKey' | 'clearApiKey'> {
  id: string;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'openai-chat',
    baseURL: 'https://api.openai.com/v1',
    structuredOutput: 'json_schema',
    models: [
      { id: 'gpt-4.1-mini', protocol: 'openai-chat', capabilities: ['text', 'vision'] },
      { id: 'gpt-transcribe', protocol: 'openai-audio', capabilities: ['speech'] },
      { id: 'gpt-4o-mini-tts', protocol: 'openai-speech', capabilities: ['tts'], voice: 'alloy' },
    ],
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    protocol: 'anthropic-messages',
    baseURL: 'https://api.anthropic.com',
    models: [{ id: 'claude-sonnet-4-6', capabilities: ['text', 'vision'] }],
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    protocol: 'openai-chat',
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
    structuredOutput: 'json_object',
    models: [{ id: 'gemini-2.5-flash', capabilities: ['text', 'vision'] }],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    protocol: 'openai-chat',
    baseURL: 'https://api.deepseek.com',
    structuredOutput: 'json_object',
    models: [{ id: 'deepseek-chat', capabilities: ['text'] }],
  },
  {
    id: 'dashscope',
    name: '阿里云百炼 / DashScope',
    protocol: 'openai-chat',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    structuredOutput: 'json_object',
    models: [{ id: 'qwen-plus', capabilities: ['text'] }],
  },
  {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    protocol: 'openai-chat',
    baseURL: 'https://api.siliconflow.cn/v1',
    structuredOutput: 'json_object',
    models: [
      { id: 'deepseek-ai/DeepSeek-V3', protocol: 'openai-chat', capabilities: ['text'] },
      {
        id: 'Qwen/Qwen2.5-VL-72B-Instruct',
        protocol: 'openai-chat',
        capabilities: ['text', 'vision'],
      },
      { id: 'FunAudioLLM/SenseVoiceSmall', protocol: 'openai-audio', capabilities: ['speech'] },
      {
        id: 'FunAudioLLM/CosyVoice2-0.5B',
        protocol: 'openai-speech',
        capabilities: ['tts'],
        voice: 'FunAudioLLM/CosyVoice2-0.5B:alex',
      },
    ],
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    protocol: 'openai-chat',
    baseURL: 'https://openrouter.ai/api/v1',
    structuredOutput: 'json_object',
    models: [{ id: 'openai/gpt-4o-mini', capabilities: ['text', 'vision'] }],
  },
  {
    id: 'ollama',
    name: 'Ollama',
    protocol: 'openai-chat',
    baseURL: 'http://127.0.0.1:11434/v1',
    structuredOutput: 'json_object',
    models: [{ id: 'qwen2.5:7b', capabilities: ['text'] }],
  },
  {
    id: 'gateway',
    name: '自定义兼容网关',
    protocol: 'openai-chat',
    baseURL: '',
    structuredOutput: 'json_object',
    models: [],
  },
  {
    id: 'speech',
    name: '自定义语音转写',
    protocol: 'openai-chat',
    baseURL: '',
    models: [{ id: 'whisper-1', protocol: 'openai-audio', capabilities: ['speech'] }],
  },
  {
    id: 'tts',
    name: '自定义语音合成 (TTS)',
    protocol: 'openai-speech',
    baseURL: '',
    models: [{ id: 'tts-1', protocol: 'openai-speech', capabilities: ['tts'], voice: 'alloy' }],
  },
];
