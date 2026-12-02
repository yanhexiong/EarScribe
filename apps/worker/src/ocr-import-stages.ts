import { basename, extname, join } from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { marked } from 'marked';
import { z } from 'zod';
import { assertPublicUrl } from '@listening/sources';
import type { DocumentOcrResult, OcrTaskRef } from '@listening/providers';
import type { ModelSettingsConfig } from '@listening/contracts';
import { createMineruOcrProvider } from '@listening/providers';
import type { ParsedDocument, TextParserPort } from '@listening/materials';
import {
  importedMaterial,
  prepareDocument,
  readModelSettings,
  toSegments,
  type Job,
  type Runtime,
} from '@listening/runtime';

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const ALLOWED_EXTENSIONS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.docx', '.pptx']);

type OcrResultCheckpoint = Omit<DocumentOcrResult, 'metadata'> & {
  metadata: Omit<DocumentOcrResult['metadata'], 'taskRef'>;
};

export interface OcrImportContext {
  runtime: Runtime;
  job: Job;
  parser: TextParserPort;
  signal: AbortSignal;
}

interface OcrImportSource {
  documentParser: ModelSettingsConfig['documentParser'];
  savedResult?: OcrResultCheckpoint;
  sourceUrl: string | null;
  filename?: string;
  originalName?: string;
  uploadPath?: string;
  uploadBytes?: Uint8Array;
  language?: string;
  parseMode: 'auto' | 'ocr' | 'vlm';
  taskRef?: OcrTaskRef;
}

function isOcrTaskRef(value: unknown): value is OcrTaskRef {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { provider?: unknown }).provider === 'string'
  );
}

function readOcrResult(value: unknown): OcrResultCheckpoint | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const result = value as Partial<OcrResultCheckpoint>;
  if (
    typeof result.markdown !== 'string' ||
    typeof result.plaintext !== 'string' ||
    typeof result.metadata !== 'object' ||
    result.metadata === null ||
    typeof result.metadata.engine !== 'string' ||
    typeof result.metadata.model !== 'string'
  )
    return undefined;
  return result as OcrResultCheckpoint;
}

function safeDisplayName(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const name = value.replace(/\\/gu, '/').split('/').at(-1)?.trim();
  return name ? name.slice(0, 255) : undefined;
}

function defaultTitle(
  input: Job['input'],
  sourceName: string | undefined,
  sourceUrl: string | null,
) {
  const supplied = typeof input.title === 'string' ? input.title.trim() : '';
  if (supplied) return supplied.slice(0, 300);
  const fromFile = sourceName
    ?.replace(/\.[^.]+$/u, '')
    .replace(/[_-]+/gu, ' ')
    .trim();
  if (fromFile) return fromFile.slice(0, 300);
  if (sourceUrl) {
    const lastPathPart = new URL(sourceUrl).pathname.split('/').at(-1) ?? '';
    let title = lastPathPart;
    try {
      title = decodeURIComponent(lastPathPart);
    } catch {}
    if (title) return title.slice(0, 300);
  }
  return 'OCR 导入文档';
}

export async function prepareOcrImportSource(context: OcrImportContext): Promise<OcrImportSource> {
  const { runtime, job } = context;
  runtime.jobs.assertActive(job.id, job.runId);
  const documentParser = readModelSettings(runtime.dir).documentParser;
  if (!documentParser.apiKey.trim()) throw new Error('请先配置 MinerU 文档解析服务 API Key');
  if (!documentParser.model.trim()) throw new Error('请先配置 MinerU 默认解析模式');
  const savedResult = readOcrResult(job.checkpoints.ocrResult);
  const inputUrl = typeof job.input.url === 'string' ? job.input.url.trim() : '';
  const inputFile = job.input.uploadFile;
  if (Boolean(inputUrl) === Boolean(inputFile))
    throw new Error('文档解析需要且只能提供一个公网文档链接或本地上传文件');

  let sourceUrl: string | null = null;
  let filename: string | undefined;
  let originalName: string | undefined;
  let uploadPath: string | undefined;
  let uploadBytes: Uint8Array | undefined;
  if (inputUrl) {
    const savedUrl = job.checkpoints.ocrSourceUrl;
    sourceUrl =
      savedResult && typeof savedUrl === 'string'
        ? savedUrl
        : await assertPublicUrl(inputUrl, { timeoutMs: 10_000 });
    if (!savedResult) {
      runtime.jobs.checkpoint(job.id, 'ocrSourceUrl', sourceUrl, job.runId);
      job.checkpoints.ocrSourceUrl = sourceUrl;
    }
  } else {
    if (
      typeof inputFile !== 'string' ||
      inputFile !== basename(inputFile) ||
      inputFile.includes('/') ||
      inputFile.includes('\\') ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,180}$/u.test(inputFile)
    )
      throw new Error('文档上传文件名无效');
    const extension = extname(inputFile).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(extension)) throw new Error('文档上传文件类型不受支持');
    uploadPath = join(runtime.dir, 'tmp', inputFile);
    originalName = safeDisplayName(job.input.originalName) ?? inputFile;
    filename = originalName;
    if (!savedResult) {
      const info = await stat(uploadPath);
      if (!info.isFile() || info.size <= 0 || info.size > MAX_UPLOAD_BYTES)
        throw new Error('文档上传文件为空或超过 50 MB');
      uploadBytes = await readFile(uploadPath);
      if (uploadBytes.byteLength > MAX_UPLOAD_BYTES) throw new Error('文档上传文件超过 50 MB');
    }
  }

  const language = typeof job.input.language === 'string' ? job.input.language : undefined;
  if (language && !/^[a-zA-Z][a-zA-Z0-9_-]{0,19}$/u.test(language))
    throw new Error('文档语言参数无效');
  const rawParseMode = job.input.parseMode;
  if (
    rawParseMode !== undefined &&
    rawParseMode !== 'auto' &&
    rawParseMode !== 'ocr' &&
    rawParseMode !== 'vlm'
  )
    throw new Error('文档解析模式无效');
  const parseMode: 'auto' | 'ocr' | 'vlm' = rawParseMode ?? 'auto';
  const taskRef = isOcrTaskRef(job.checkpoints.ocrTaskRef) ? job.checkpoints.ocrTaskRef : undefined;
  return {
    documentParser,
    savedResult,
    sourceUrl,
    filename,
    originalName,
    uploadPath,
    uploadBytes,
    language,
    parseMode,
    taskRef,
  };
}

export async function runOcrExtraction(
  context: OcrImportContext,
  source: OcrImportSource,
): Promise<OcrResultCheckpoint> {
  const { runtime, job, signal } = context;
  let ocrResult = source.savedResult;
  if (!ocrResult) {
    runtime.jobs.update(
      job.id,
      { stage: source.taskRef ? '恢复文档解析任务' : '提交文档解析任务' },
      job.runId,
    );
    runtime.jobs.setCheckpoints(job.id, { externalPending: !source.taskRef }, job.runId);
    job.checkpoints.externalPending = !source.taskRef;
    const provider = createMineruOcrProvider({
      baseURL: source.documentParser.baseURL,
      model: source.documentParser.model,
      apiKey: source.documentParser.apiKey,
    });
    let result: DocumentOcrResult;
    try {
      result = await provider.extract(
        source.sourceUrl
          ? {
              source: { kind: 'url', url: source.sourceUrl },
              language: source.language,
              parseMode: source.parseMode,
            }
          : {
              source: { kind: 'file', filename: source.filename!, bytes: source.uploadBytes! },
              language: source.language,
              parseMode: source.parseMode,
            },
        {
          signal,
          taskRefResume: source.taskRef,
          onTaskCreated: (createdRef) => {
            runtime.jobs.setCheckpoints(
              job.id,
              {
                ocrTaskRef: createdRef,
                externalPending: false,
              },
              job.runId,
            );
            job.checkpoints.ocrTaskRef = createdRef;
            job.checkpoints.externalPending = false;
          },
        },
      );
    } catch (error) {
      const externalPending = runtime.jobs.getCheckpoint(job.id, 'externalPending', (value) =>
        z.boolean().parse(value),
      );
      const submittedTask = runtime.jobs.getCheckpoint(job.id, 'ocrTaskRef');
      if (externalPending && !submittedTask) {
        const detail = error instanceof Error ? error.message : '文档解析请求失败';
        throw new Error(`文档解析任务提交结果未知；为避免重复计费，系统已禁用自动重试。${detail}`, {
          cause: error,
        });
      }
      throw error;
    }
    runtime.jobs.assertActive(job.id, job.runId);
    ocrResult = {
      markdown: result.markdown,
      plaintext: result.plaintext,
      metadata: {
        engine: result.metadata.engine,
        model: result.metadata.model,
        dataId: result.metadata.dataId,
        fileName: result.metadata.fileName,
        archiveEntries: result.metadata.archiveEntries,
      },
    };
    runtime.jobs.setCheckpoints(job.id, { ocrResult, externalPending: false }, job.runId);
    job.checkpoints.ocrResult = ocrResult;
    job.checkpoints.externalPending = false;
  } else if (job.checkpoints.externalPending) {
    runtime.jobs.checkpoint(job.id, 'externalPending', false, job.runId);
    job.checkpoints.externalPending = false;
  }
  return ocrResult;
}

export async function commitOcrResult(
  context: OcrImportContext,
  source: OcrImportSource,
  ocrResult: OcrResultCheckpoint,
) {
  const { runtime, job, parser } = context;
  runtime.jobs.assertActive(job.id, job.runId);
  runtime.jobs.update(job.id, { stage: '整理解析结果并创建待校对材料' }, job.runId);
  const html = await marked.parse(ocrResult.markdown);
  const parsed = await parser.parse({
    format: 'html',
    mimeType: 'text/html',
    filename: 'ocr-result.html',
    sourceUrl: source.sourceUrl,
    content: html,
  });
  if (!parsed.text.trim()) throw new Error('文档解析结果中没有可用正文');

  const title = defaultTitle(job.input, source.originalName, source.sourceUrl);
  const taskMetadata = {
    engine: ocrResult.metadata.engine,
    model: ocrResult.metadata.model,
    dataId: ocrResult.metadata.dataId,
    fileName: ocrResult.metadata.fileName,
    archiveEntries: ocrResult.metadata.archiveEntries,
  };
  const parsedWithOcrMetadata = { ...parsed, ocrMetadata: taskMetadata } as ParsedDocument;
  const originalMarkdownName = source.originalName
    ? `${source.originalName}.ocr.md`
    : 'ocr-result.md';
  const commitDocument = await prepareDocument(runtime, parsedWithOcrMetadata, {
    bytes: new TextEncoder().encode(ocrResult.markdown),
    filename: originalMarkdownName,
  });
  const created = runtime.store.transaction(() => {
    runtime.jobs.assertActive(job.id, job.runId);
    const existing = importedMaterial(runtime, 'ocr_import', job.id);
    if (existing)
      return {
        materialId: existing.id,
        revisionId: existing.currentRevisionId,
        reused: true,
      };
    const material = runtime.app.createMaterial({
      title,
      source: 'ocr_import',
      sourceItemId: job.id,
      sourceUrl: source.sourceUrl,
      language: source.language ?? 'en',
      intendedUse: 'unknown',
      initialText: parsed.text,
      initialSegments: toSegments(parsed),
    });
    if (typeof job.input.collectionId === 'string' && job.input.collectionId)
      runtime.library.attachImportedMaterial(job.input.collectionId, material.material.id);
    if (material.revision) commitDocument(material.revision.id);
    return {
      materialId: material.material.id,
      revisionId: material.revision?.id ?? null,
      reused: false,
    };
  });
  return {
    ...created,
    sourceUrl: source.sourceUrl,
    ocr: taskMetadata,
    needsReview: true,
  };
}
