import { createMineruOcrWorkflow } from './ocr-workflow.js';

export type OcrSource =
  { kind: 'url'; url: string } | { kind: 'file'; filename: string; bytes: Uint8Array };

export interface DocumentOcrInput {
  source: OcrSource;
  language?: string;
  /** Task-level override; auto keeps the configured MinerU model version. */
  parseMode?: 'auto' | 'ocr' | 'vlm';
}

export type OcrTaskRefValue = string | number | boolean | null;

/** A JSON-serializable task handle owned by an OCR provider. */
export interface OcrTaskRef {
  provider: string;
  [key: string]: OcrTaskRefValue;
}

export interface DocumentOcrResult {
  markdown: string;
  plaintext: string;
  metadata: {
    engine: string;
    model: string;
    taskRef: OcrTaskRef;
    dataId: string | null;
    fileName: string | null;
    archiveEntries: string[];
  };
}

export interface DocumentOcrOptions {
  signal?: AbortSignal;
  taskRefResume?: OcrTaskRef;
  onTaskCreated?: (taskRef: OcrTaskRef) => Promise<void> | void;
}

export interface DocumentOcrPort {
  extract(input: DocumentOcrInput, options?: DocumentOcrOptions): Promise<DocumentOcrResult>;
}

export interface MineruOcrConfig {
  baseURL: string;
  model: string;
  apiKey: string;
}

export interface MineruOcrProviderOptions {
  fetcher?: typeof fetch;
  pollIntervalMs?: number;
  timeoutMs?: number;
  maxPolls?: number;
  maxUploadBytes?: number;
}

export function createMineruOcrProvider(
  config: MineruOcrConfig,
  options: MineruOcrProviderOptions = {},
): DocumentOcrPort {
  return createMineruOcrWorkflow(config, options);
}
