import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { TextProvider } from '@listening/providers';
import {
  componentRequired,
  findPdfPython,
  getExport,
  mediaTool,
  pdfExportAvailable,
  runTool,
  type Job,
  type Runtime,
} from '@listening/runtime';
import { appendExportAudio } from './library-export-audio.js';
import { appendExportDocuments } from './library-export-documents.js';
import { writeLibraryExport } from './library-export-package.js';
import {
  populateExportTranslations,
  translateMissingExportSegments,
} from './library-export-translation.js';
import type { LibraryExportContext, ExportProgress } from './library-export-context.js';
import type { WorkerTextProviderConfig } from './worker-adapters.js';
import JSZip from 'jszip';

export async function libraryExport(
  runtime: Runtime,
  job: Job,
  provider: (config: WorkerTextProviderConfig) => TextProvider,
  progress: ExportProgress,
) {
  const exportId = String(job.input.exportId);
  const record = getExport(runtime, exportId);
  const controller = new AbortController();
  const active = () => {
    controller.signal.throwIfAborted();
    runtime.jobs.assertActive(job.id, job.runId);
    getExport(runtime, exportId);
  };
  const timer = setInterval(() => {
    try {
      active();
    } catch (error) {
      controller.abort(error);
    }
  }, 200);
  timer.unref();
  const scratch = join(runtime.dir, 'tmp', `export-${job.id}-${job.runId}`);
  const tool = (args: string[]) =>
    runTool(
      mediaTool('ffmpeg', runtime.dir),
      ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args],
      120000,
      controller.signal,
    );
  try {
    active();
    await mkdir(scratch, { recursive: true, mode: 0o700 });
    if (
      record.options.document.format === 'pdf' &&
      process.env.LISTENING_DESKTOP === '1' &&
      !(await pdfExportAvailable(controller.signal))
    )
      componentRequired('pdf-export', 'PDF 讲义导出环境', '安装');
    const python = findPdfPython();
    const context: LibraryExportContext = {
      runtime,
      job,
      exportId,
      record,
      options: record.options,
      parts: structuredClone(record.parts),
      scratch,
      controller,
      zip: new JSZip(),
      progress,
      active,
      runTool: tool,
      runPdfExport: (scriptPath, docxPath, pdfPath) =>
        runTool(python, [scriptPath, docxPath, pdfPath], 120000, controller.signal),
    };
    await translateMissingExportSegments(context, provider);
    populateExportTranslations(context);
    if (record.options.audio.enabled !== false) await appendExportAudio(context);
    await appendExportDocuments(context);
    return await writeLibraryExport(context);
  } finally {
    clearInterval(timer);
    await rm(scratch, { recursive: true, force: true });
  }
}
