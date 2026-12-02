import { decodeStoredAudioRegionReport } from '../audio-region-store.js';
import { decodeAudioTextAlignment, decodeParsedDocument } from './documents.js';
import {
  decodeMaterialProcessingOptions,
  decodeTextProcessing,
  validatePreferences,
} from './config.js';
import { validateJobRecord } from './jobs.js';
import { decodeStoredExport } from './library.js';
import { decodeStoredMedia, decodeStoredVideo } from './media.js';
import {
  decodeBackupRecord,
  decodeImportAsset,
  decodeLocalImportRecord,
  decodeRestoreRecord,
  decodeStoredSourceCandidate,
  validateMaintenance,
  validateProcessingReport,
  validateSessionEvent,
  validateSessionSummary,
  validateSourceEvidence,
} from './records.js';
import type { RecordDecoderRegistry } from '@listening/storage';
import { decodeOriginalDocument } from './source-documents.js';
import { decodeLocalInferenceSlot } from '../local-inference-slot.js';

/** Read-time validation for the runtime's known record collections. */
export const runtimeRecordDecoders = {
  alignments: decodeAudioTextAlignment,
  audioRegions: decodeStoredAudioRegionReport,
  backups: decodeBackupRecord,
  candidates: decodeStoredSourceCandidate,
  documents: decodeParsedDocument,
  events: validateSessionEvent,
  exports: decodeStoredExport,
  importAssets: decodeImportAsset,
  jobs: validateJobRecord,
  localImports: decodeLocalImportRecord,
  localInference: decodeLocalInferenceSlot,
  maintenance: validateMaintenance,
  materialProcessingOptions: decodeMaterialProcessingOptions,
  media: decodeStoredMedia,
  originalDocuments: decodeOriginalDocument,
  preferences: validatePreferences,
  processingReports: validateProcessingReport,
  restores: decodeRestoreRecord,
  sourceEvidence: validateSourceEvidence,
  summaries: validateSessionSummary,
  textProcessing: decodeTextProcessing,
  videoSources: decodeStoredVideo,
} satisfies RecordDecoderRegistry;

export { decodeAudioTextAlignment, decodeParsedDocument } from './documents.js';
export {
  decodeMaterialProcessingOptions,
  decodeTextProcessing,
  validatePreferences,
} from './config.js';
export { decodeJobRecord, decodeJobWithoutPayloads, validateJobRecord } from './jobs.js';
export { decodeStoredExport } from './library.js';
export { decodeStoredMedia, decodeStoredVideo } from './media.js';
export {
  decodeBackupRecord,
  decodeImportAsset,
  decodeLocalImportRecord,
  decodeRestoreRecord,
  decodeStoredSourceCandidate,
  validateMaintenance,
  validateProcessingReport,
  validateSessionEvent,
  validateSessionSummary,
  validateSourceEvidence,
} from './records.js';
export { decodeStoredAudioRegionReport, validateAudioRegionReport } from '../audio-region-store.js';
export { decodeOriginalDocument } from './source-documents.js';
