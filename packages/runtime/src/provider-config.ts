export interface V1ProviderSlot {
  baseURL: string;
  model: string;
  apiKey: string;
}

export interface V1ProviderSlots {
  text: V1ProviderSlot;
  speech: V1ProviderSlot;
  ocr: V1ProviderSlot;
}

export const defaultV1ProviderSlots = (): V1ProviderSlots => ({
  text: { baseURL: 'https://api.openai.com/v1', model: '', apiKey: '' },
  speech: { baseURL: 'https://api.openai.com/v1', model: 'whisper-1', apiKey: '' },
  ocr: { baseURL: 'https://mineru.net/api/v4', model: 'vlm', apiKey: '' },
});
