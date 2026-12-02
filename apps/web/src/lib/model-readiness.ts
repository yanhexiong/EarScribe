import type { ModelSettingsView } from '@listening/contracts';
import type { ProviderStatus } from './provider-status';

/** What the authoring pages need to know about models, read from the per-feature settings. */
export interface ModelReadiness {
  /** The model assigned to AI cloze (or the default text model it follows). */
  aiCloze: ProviderStatus;
  clozeModel: string;
  speech: ProviderStatus;
  speechModel: string;
}

export const UNAVAILABLE_MODEL_READINESS: ModelReadiness = {
  aiCloze: 'unavailable',
  clozeModel: '',
  speech: 'unavailable',
  speechModel: '',
};

export function modelReadiness(view: ModelSettingsView): ModelReadiness {
  const { cloze, speech } = view.resolvedFeatures;
  return {
    aiCloze: cloze.available ? 'ready' : 'missing',
    clozeModel: cloze.model ?? '',
    speech: speech.available ? 'ready' : 'missing',
    speechModel: speech.model ?? '',
  };
}

export async function loadModelReadiness(
  read: () => Promise<ModelSettingsView>,
): Promise<ModelReadiness> {
  try {
    return modelReadiness(await read());
  } catch {
    return UNAVAILABLE_MODEL_READINESS;
  }
}
