import type {
  LocalSpeechModelId,
  LocalSpeechSettings,
  LocalTranscriptionRequest,
  ComponentSettings,
  LocalHardwareRecommendation,
  InferenceRuntimeSettingsView,
  LocalInferenceSettings,
  InferenceProfile,
  AcceleratedSpeechFormat,
} from '@listening/contracts';

export interface LocalSpeechApi {
  getLocalSpeechSettings(signal?: AbortSignal): Promise<LocalSpeechSettings>;
  setLocalSpeechDownloadSource(downloadSource: string): Promise<LocalSpeechSettings>;
  /** null is the official PyPI index. */
  setLocalSpeechPythonIndex(pythonIndex: string | null): Promise<LocalSpeechSettings>;
  /** Starts (or returns the running) install job for the shared offline runtime. */
  installLocalRuntime(): Promise<{ jobId: string }>;
  setFfmpegSource(ffmpegSource: string): Promise<ComponentSettings>;
  getInferenceHardware(refresh?: boolean): Promise<LocalHardwareRecommendation>;
  getInferenceRuntimes(): Promise<InferenceRuntimeSettingsView>;
  saveInferenceSettings(settings: LocalInferenceSettings): Promise<LocalInferenceSettings>;
  installInferenceRuntime(id: InferenceProfile): Promise<{ jobId: string }>;
  removeInferenceRuntime(id: InferenceProfile): Promise<unknown>;
  installAcceleratedSpeechModel(
    model: LocalSpeechModelId,
    format: AcceleratedSpeechFormat,
  ): Promise<{ jobId: string }>;
  downloadLocalSpeechModel(modelId: LocalSpeechModelId): Promise<{ jobId: string }>;
  deleteLocalSpeechModel(modelId: LocalSpeechModelId): Promise<LocalSpeechSettings>;
  transcribeMaterialLocally(
    materialId: string,
    input: LocalTranscriptionRequest,
  ): Promise<{ jobId: string }>;
}

type Request = <T>(path: string, init?: RequestInit) => Promise<T>;

export function createLocalSpeechApi(request: Request): LocalSpeechApi {
  return {
    getLocalSpeechSettings: (signal) => request('/local-speech', { signal }),
    setLocalSpeechDownloadSource: (downloadSource) =>
      request('/local-speech', {
        method: 'PATCH',
        body: JSON.stringify({ downloadSource }),
      }),
    setLocalSpeechPythonIndex: (pythonIndex) =>
      request('/local-speech/python-index', {
        method: 'PUT',
        body: JSON.stringify({ pythonIndex }),
      }),
    installLocalRuntime: () => request('/local-runtime/install', { method: 'POST' }),
    setFfmpegSource: (ffmpegSource) =>
      request('/components/settings/ffmpeg-source', {
        method: 'PUT',
        body: JSON.stringify({ ffmpegSource }),
      }),
    getInferenceHardware: (refresh) =>
      request('/local-inference/hardware' + (refresh ? '?refresh=1' : '')),
    getInferenceRuntimes: () => request('/local-inference/runtimes'),
    saveInferenceSettings: (settings) =>
      request('/local-inference/settings', { method: 'PUT', body: JSON.stringify(settings) }),
    installInferenceRuntime: (id) =>
      request('/local-inference/runtimes/' + id + '/install', { method: 'POST' }),
    removeInferenceRuntime: (id) =>
      request('/local-inference/runtimes/' + id, { method: 'DELETE' }),
    installAcceleratedSpeechModel: (id, format) =>
      request('/local-inference/models/' + id + '/' + format + '/install', { method: 'POST' }),
    downloadLocalSpeechModel: (modelId) =>
      request('/local-speech/models/' + encodeURIComponent(modelId) + '/download', {
        method: 'POST',
      }),
    deleteLocalSpeechModel: (modelId) =>
      request('/local-speech/models/' + encodeURIComponent(modelId), { method: 'DELETE' }),
    transcribeMaterialLocally: (materialId, input) =>
      request('/materials/' + encodeURIComponent(materialId) + '/local-transcription', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
  };
}
