import type JSZip from 'jszip';
import type { Job, Runtime, StoredExport, ExportPart } from '@listening/runtime';

export type ExportProgress = (key: string, label: string, detail?: string) => void;

export interface LibraryExportContext {
  runtime: Runtime;
  job: Job;
  exportId: string;
  record: StoredExport;
  options: StoredExport['options'];
  parts: ExportPart[];
  scratch: string;
  controller: AbortController;
  zip: JSZip;
  progress: ExportProgress;
  active(): void;
  runTool(args: string[]): Promise<unknown>;
  runPdfExport(scriptPath: string, docxPath: string, pdfPath: string): Promise<unknown>;
}
