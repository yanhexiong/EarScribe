import type { JobType } from '@listening/contracts';
import type { JobHandler } from './job-handler.js';
import { installComponent } from './component-install.js';
import { runAudioAnalysis } from './job-handlers/analyze-audio.js';
import { runBackup } from './job-handlers/backup.js';
import { runDerivedRebuild } from './job-handlers/derived-rebuild.js';
import { runErrorSummary } from './job-handlers/error-summary.js';
import { runGeneration } from './job-handlers/generate.js';
import { runLibraryExport } from './job-handlers/library-export.js';
import { runLocalImport } from './job-handlers/local-import.js';
import { runLocalRuntimeInstall } from './job-handlers/local-runtime-install.js';
import { runLocalSpeech } from './job-handlers/local-speech.js';
import { runOcrImport } from './job-handlers/ocr-import.js';
import { runTextProcessing } from './job-handlers/process-text.js';
import { runSourceImport } from './job-handlers/source-import.js';
import { runSourceRefresh } from './job-handlers/source-refresh.js';
import { runSubtitleOcr } from './job-handlers/subtitle-ocr.js';
import { runTranscriptionExcerpt } from './job-handlers/transcribe-excerpt.js';
import { runTranslation } from './job-handlers/translation.js';
import { runTranslationImportTask } from './translation-import.js';
import { runUrlImport } from './job-handlers/url-import.js';
import { runVideoFetch } from './job-handlers/video-fetch.js';

export const jobHandlers = {
  align: runGeneration,
  analyze_audio: runAudioAnalysis,
  backup: runBackup,
  component_install: installComponent,
  derived_rebuild: runDerivedRebuild,
  error_summary: runErrorSummary,
  generate: runGeneration,
  library_export: runLibraryExport,
  local_import: runLocalImport,
  local_model_download: runLocalSpeech,
  local_runtime_install: runLocalRuntimeInstall,
  local_transcribe: runLocalSpeech,
  ocr_import: runOcrImport,
  process_text: runTextProcessing,
  source_import: runSourceImport,
  source_refresh: runSourceRefresh,
  subtitle_ocr: runSubtitleOcr,
  transcribe_excerpt: runTranscriptionExcerpt,
  translate_segments: runTranslation,
  translation_import: runTranslationImportTask,
  url_import: runUrlImport,
  video_fetch: runVideoFetch,
} satisfies Record<JobType, JobHandler>;

export function isJobType(type: string): type is JobType {
  return Object.hasOwn(jobHandlers, type);
}

export function getJobHandler(type: string): JobHandler {
  if (!isJobType(type)) throw new Error('不支持的任务类型');
  return jobHandlers[type];
}
