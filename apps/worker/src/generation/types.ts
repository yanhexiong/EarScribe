import type {
  MaterialDetail,
  MaterialProcessingOptions,
  MaterialRevision,
  Segment,
  AudioRegionAnalysisReport,
  AudioProcessingConfig,
  TaskProgressStep,
  TaskProgressStepStatus,
  TextProcessingConfig,
} from '@listening/contracts';
import type { Runtime, Job, StoredMedia } from '@listening/runtime';
import type { ParsedDocument } from '@listening/materials';
import type {
  WorkerAdapters,
  WorkerSpeechProviderConfig,
  WorkerTextProviderConfig,
} from '../worker-adapters.js';

export interface GenerationOperations {
  checkpoint(key: string, value: unknown): void;
  progress(key: string, label: string, patch?: Partial<TaskProgressStep>): void;
  finishStep(
    key: string,
    detail?: string,
    status?: Exclude<TaskProgressStepStatus, 'running'>,
  ): void;
  external<T>(step: string, operation: () => Promise<T>): Promise<T>;
  runAudioRegionAnalysis(
    media: StoredMedia,
    config: AudioProcessingConfig,
    mode: 'reuse' | 'refresh',
  ): Promise<{ report: AudioRegionAnalysisReport; reused: boolean }>;
}

export interface GenerationInput {
  runtime: Runtime;
  adapters: WorkerAdapters;
  job: Job;
  baseProcessingConfig: TextProcessingConfig;
  savedProcessingOptions?: MaterialProcessingOptions;
  operations: GenerationOperations;
}

export interface ValidatedGeneration {
  runtime: Runtime;
  adapters: WorkerAdapters;
  job: Job;
  operations: GenerationOperations;
  materialId: string;
  detail: MaterialDetail;
  revision: MaterialRevision | null;
  parsed: ParsedDocument | null;
  originalSegments: Segment[];
  configs: { text?: WorkerTextProviderConfig; speech?: WorkerSpeechProviderConfig };
  processingConfig: TextProcessingConfig;
  savedProcessingOptions?: MaterialProcessingOptions;
  media: StoredMedia | undefined;
  shouldAlign: boolean;
  shouldTranscribe: boolean;
  transcriptionSettings: { language: string; chunkSeconds: number };
  alignmentWarnings: string[];
}

export interface PreparedGeneration extends ValidatedGeneration {
  revision: MaterialRevision;
  parsed: ParsedDocument;
}

export function combineProcessingConfig(
  base: TextProcessingConfig,
  options: MaterialProcessingOptions | undefined,
): TextProcessingConfig {
  return options ? { ...base, ...options } : base;
}
