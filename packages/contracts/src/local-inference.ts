export const INFERENCE_PROFILES = ['cpu', 'openvino', 'directml', 'cuda'] as const;
export type InferenceProfile = (typeof INFERENCE_PROFILES)[number];

export const INFERENCE_DEVICES = [
  'auto',
  'cpu',
  'openvino-npu',
  'openvino-gpu',
  'directml',
  'cuda',
] as const;
export const SPEECH_INFERENCE_DEVICES = [...INFERENCE_DEVICES, 'vulkan'] as const;
export type InferenceDevice = (typeof SPEECH_INFERENCE_DEVICES)[number];
export type InferenceWorkload = keyof InferencePreferences;
export interface InferencePreferences {
  speech: InferenceDevice;
  alignment: (typeof INFERENCE_DEVICES)[number];
  ocr: (typeof INFERENCE_DEVICES)[number];
}
export interface LocalInferenceSettings {
  selectedProfiles: InferenceProfile[];
  executionPreference: 'auto' | InferencePreferences;
}
export interface InferenceDiagnostics {
  actualProfile: InferenceProfile;
  actualDevice: string;
  executionProvider: string;
  fallbackReason: string | null;
}

export type HardwareVendor = 'nvidia' | 'amd' | 'intel' | 'qualcomm' | 'other';
export type AcceleratorStatus = 'ready' | 'driver_issue' | 'missing';
export interface GPUHardware {
  name: string;
  vendor: Exclude<HardwareVendor, 'qualcomm'>;
  discrete: boolean | null;
  vramBytes: number | null;
  architecture: string | null;
  driverVersion: string | null;
  status: AcceleratorStatus;
  cudaCompute: number | null;
  adapterIndex?: number;
  dx12?: boolean;
}
export interface NPUHardware {
  name: string;
  vendor: HardwareVendor;
  status: AcceleratorStatus;
}
export interface LocalHardware {
  platform: string;
  arch: string;
  cpu: { name: string; threads: number; cores: number | null; avx2: boolean | null };
  ram: { totalGiB: number; freeGiB: number };
  disk: { freeGiB: number | null };
  gpus: GPUHardware[];
  npus: NPUHardware[];
}
export interface BilingualText {
  'zh-CN': string;
  en: string;
}
export type HardwareVerdict =
  'strongly_recommended' | 'recommended' | 'lightweight_only' | 'not_recommended';
export interface HardwareProfileRecommendation {
  id: InferenceProfile;
  supported: boolean;
  recommended: boolean;
  status: 'recommended' | 'available' | 'not_detected' | 'unsupported';
  targetDevices: string[];
  estimatedDownloadBytes: number;
  requirement: BilingualText;
  reason: BilingualText;
  caveat: BilingualText | null;
}
export interface LocalHardwareRecommendation extends LocalHardware {
  overallVerdict: HardwareVerdict;
  explanation: BilingualText;
  recommendedModels: ('small.en' | 'large-v3-turbo')[];
  profiles: HardwareProfileRecommendation[];
}
export interface InferenceRuntimeSlot {
  id: InferenceProfile;
  state: 'missing' | 'installing' | 'ready';
  path: string | null;
  installedBytes: number | null;
  jobId: string | null;
  removable: boolean;
  legacy: boolean;
  speechFormats: ('ctranslate2' | 'openvino-ir' | 'ggml-vulkan')[];
}
export const ACCELERATED_SPEECH_FORMATS = ['openvino-ir', 'ggml-vulkan'] as const;
export type AcceleratedSpeechFormat = (typeof ACCELERATED_SPEECH_FORMATS)[number];
export interface AcceleratedSpeechModelView {
  modelId: 'small.en' | 'large-v3-turbo';
  format: AcceleratedSpeechFormat;
  sizeBytes: number;
  ready: boolean;
  jobId: string | null;
}

export interface InferenceRuntimeSettingsView extends LocalInferenceSettings {
  slots: InferenceRuntimeSlot[];
  models: AcceleratedSpeechModelView[];
  acceleratorCtcReady: boolean;
}
