import type {
  FetchedModelRecord,
  ModelFeatureAssignment,
  ModelFeatureKey,
  ModelProviderProtocol,
  ModelProviderTemplate,
  ModelRecord,
  ModelSettingsView,
  ModelStructuredOutput,
} from '@listening/contracts';
import { defaultTransport } from './connection';

export const getProviderGuideUrl = (locale: string) =>
  defaultTransport.resolveApiUrl(locale === 'en' ? '/help/providers?locale=en' : '/help/providers');

export interface ProviderSaveInput {
  name: string;
  protocol: ModelProviderProtocol;
  baseURL: string;
  /** Omitted keeps the stored key; never send the public DTO back as a save request. */
  apiKey?: string;
  clearApiKey?: boolean;
  structuredOutput?: ModelStructuredOutput;
  models: ModelRecord[];
}

export interface DocumentParserSaveInput {
  baseURL: string;
  model: string;
  apiKey?: string;
  clearApiKey?: boolean;
}

export interface ModelTestResult {
  ok: boolean;
  durationMs: number;
  message: string;
}

export interface ModelListResult {
  models: FetchedModelRecord[];
  message?: string;
}

export interface ModelSettingsApi {
  getModelSettings(signal?: AbortSignal): Promise<ModelSettingsView>;
  createModelProvider(input: ProviderSaveInput): Promise<ModelSettingsView>;
  updateModelProvider(id: string, input: Partial<ProviderSaveInput>): Promise<ModelSettingsView>;
  deleteModelProvider(id: string): Promise<ModelSettingsView>;
  activateModelProvider(id: string): Promise<ModelSettingsView>;
  exportModelProviders(): Promise<ModelProviderTemplate>;
  importModelProviders(template: unknown): Promise<ModelSettingsView>;
  fetchProviderModels(id: string, signal?: AbortSignal): Promise<ModelListResult>;
  testProviderModel(id: string, model: string, signal?: AbortSignal): Promise<ModelTestResult>;
  saveFeatureModels(
    features: Record<ModelFeatureKey, ModelFeatureAssignment>,
  ): Promise<ModelSettingsView>;
  saveDocumentParser(input: DocumentParserSaveInput): Promise<ModelSettingsView>;
  /** Probes MinerU with unsaved form values; omitted fields use the saved configuration. */
  testDocumentParser(
    input: { baseURL?: string; apiKey?: string },
    signal?: AbortSignal,
  ): Promise<ModelTestResult>;
}

type Request = <T>(path: string, init?: RequestInit) => Promise<T>;

function body(method: string, value: unknown, signal?: AbortSignal): RequestInit {
  return { method, body: JSON.stringify(value), ...(signal ? { signal } : {}) };
}

export function createModelSettingsApi(request: Request): ModelSettingsApi {
  const provider = (id: string) => '/settings/providers/' + encodeURIComponent(id);
  return {
    getModelSettings: (signal) => request('/settings/models', signal ? { signal } : {}),
    createModelProvider: (input) => request('/settings/providers', body('POST', input)),
    updateModelProvider: (id, input) => request(provider(id), body('PATCH', input)),
    deleteModelProvider: (id) => request(provider(id), { method: 'DELETE' }),
    activateModelProvider: (id) => request(provider(id) + '/activate', body('POST', {})),
    exportModelProviders: () => request('/settings/provider-template'),
    importModelProviders: (template) =>
      request('/settings/provider-template', body('POST', template)),
    fetchProviderModels: (id, signal) =>
      request(provider(id) + '/models/fetch', body('POST', {}, signal)),
    testProviderModel: (id, model, signal) =>
      request(provider(id) + '/test', body('POST', { model }, signal)),
    saveFeatureModels: (features) => request('/settings/features', body('PUT', { features })),
    saveDocumentParser: (input) => request('/settings/document-parser', body('PUT', input)),
    testDocumentParser: (input, signal) =>
      request('/settings/document-parser/test', body('POST', input, signal)),
  };
}
