import { createHash } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { runtimeRecordDecoders } from '@listening/runtime';
import {
  resolveExamPackTrack,
  examPackGroup,
  examPackSections,
  examPackTrackTitle,
} from '@listening/contracts';
import type { ParsedDocument } from '@listening/materials';
import { applyImportDocumentOptions } from '@listening/materials';
import {
  attachVideo,
  commitVideo,
  prepareDocument,
  prepareImportedAudio,
  prepareVideo,
  readImportAsset,
  readTextProcessingConfig,
  saveMediaFromPath,
  toSegments,
  videoSourceView,
  type StoredMedia,
} from '@listening/runtime';
import type { LocalImportContext } from './local-import-context.js';

interface LocalImportAssets {
  mediaInput?: Awaited<ReturnType<typeof readImportAsset>>;
  documentInput?: Awaited<ReturnType<typeof readImportAsset>>;
  parsed?: ParsedDocument;
  original?: { bytes: Uint8Array; filename: string };
}

interface LocalImportCommit {
  context: LocalImportContext;
  key: string;
  parsed?: ParsedDocument;
  media?: StoredMedia;
  commitDocument?: (revisionId: string) => void;
}

export async function runLocalImportWorkflow(context: LocalImportContext) {
  const { runtime, job, input } = context;
  const key = createHash('sha256')
    .update(
      JSON.stringify({ jobId: job.id, input, processing: job.checkpoints.textProcessingConfig }),
    )
    .digest('hex');
  const existing = runtime.store.get('localImports', key, runtimeRecordDecoders.localImports);
  if (
    existing &&
    runtime.store
      .read({ aggregate: 'material', id: existing.materialId })
      .materials.some((material) => material.id === existing.materialId)
  ) {
    if (
      input.mediaKind === 'video' &&
      input.mediaUpload &&
      videoSourceView(runtime, existing.materialId).status !== 'ready'
    ) {
      const asset = await readImportAsset(runtime, input.mediaUpload, job.id);
      await attachVideo(
        runtime,
        existing.materialId,
        asset.path,
        null,
        context.active,
        context.signal,
        context.videoProgress,
        10 * 60_000,
      );
    }
    return { ...existing, reused: true };
  }

  const assets = await readLocalImportAssets(context);
  const parsedAssets = await parseLocalImportDocument(context, assets);
  const media = await prepareLocalImportAudio(context, parsedAssets);
  context.active();
  const commitDocument = parsedAssets.parsed
    ? await prepareDocument(runtime, parsedAssets.parsed, parsedAssets.original)
    : undefined;
  context.active();
  runtime.jobs.update(job.id, { stage: '保存待校对材料' }, job.runId);

  let preparedVideo: Awaited<ReturnType<typeof prepareVideo>> | null = null;
  try {
    if (input.mediaKind === 'video' && parsedAssets.mediaInput && media)
      preparedVideo = await prepareVideo(
        runtime,
        parsedAssets.mediaInput.path,
        media.durationMs,
        null,
        context.signal,
        context.videoProgress,
        10 * 60_000,
      );
    const result = commitLocalMaterial({
      context,
      key,
      parsed: parsedAssets.parsed,
      media,
      commitDocument,
    });
    if (preparedVideo) await commitVideo(runtime, result.materialId, preparedVideo, context.active);
    return result;
  } finally {
    if (preparedVideo) await rm(preparedVideo.path, { force: true });
  }
}

async function readLocalImportAssets(context: LocalImportContext): Promise<LocalImportAssets> {
  const { runtime, job, input } = context;
  runtime.jobs.update(job.id, { stage: '检查上传文件与参数' }, job.runId);
  const mediaInput = input.mediaUpload
    ? await readImportAsset(runtime, input.mediaUpload, job.id)
    : undefined;
  const documentInput = input.documentUpload
    ? await readImportAsset(runtime, input.documentUpload, job.id)
    : undefined;
  if (mediaInput && mediaInput.asset.kind !== input.mediaKind)
    throw new Error('媒体文件类型与任务参数不一致');
  if (documentInput && !['subtitle', 'document'].includes(documentInput.asset.kind))
    throw new Error('文字文件引用无效');
  context.active();
  return { mediaInput, documentInput };
}

async function parseLocalImportDocument(
  context: LocalImportContext,
  assets: LocalImportAssets,
): Promise<LocalImportAssets> {
  const { job, input, parser } = context;
  if (!assets.documentInput && !input.text?.trim()) return assets;
  context.runtime.jobs.update(job.id, { stage: '解析正文和字幕时间' }, job.runId);
  const original = assets.documentInput
    ? {
        bytes: await readFile(assets.documentInput.path),
        filename: assets.documentInput.asset.originalName,
      }
    : undefined;
  const parsed = applyImportDocumentOptions(
    await parser.parse({
      format: input.format,
      content: original?.bytes ?? input.text!,
      filename: original?.filename,
    }),
    input.importOptions?.parsingOptions,
    readTextProcessingConfig(context.runtime),
  );
  context.active();
  if (!parsed.text.trim())
    throw new Error(
      parsed.warnings.map((warning) => warning.message).join('；') ||
        '文件没有可提取的正文；扫描文档请使用文档 OCR',
    );
  return { ...assets, parsed, original };
}

async function prepareLocalImportAudio(
  context: LocalImportContext,
  assets: LocalImportAssets,
): Promise<StoredMedia | undefined> {
  const { runtime, job } = context;
  if (!assets.mediaInput) return undefined;
  runtime.jobs.update(job.id, { stage: '检查媒体音轨' }, job.runId);
  const preparedAudio = await prepareImportedAudio(
    runtime.dir,
    assets.mediaInput.path,
    context.signal,
    (mode, codec) =>
      runtime.jobs.update(
        job.id,
        {
          stage: mode === 'copy' ? `复用原始 ${codec?.toUpperCase()} 音轨` : '转换音轨为 MP3',
        },
        job.runId,
      ),
  );
  try {
    context.active();
    return await saveMediaFromPath(
      runtime.dir,
      runtime.store,
      preparedAudio.path,
      `imported-audio${preparedAudio.extension}`,
      context.active,
      context.signal,
    );
  } finally {
    await rm(preparedAudio.path, { force: true });
  }
}

function commitLocalMaterial({ context, key, parsed, media, commitDocument }: LocalImportCommit) {
  const { runtime, job, input } = context;
  const examPack = resolveExamPackTrack(input.examPackPath, input.mediaName, input.documentName);
  return runtime.store.transaction(() => {
    context.active();
    const created = runtime.app.createMaterial({
      title: input.title,
      language: input.language,
      importBilingualHandling: input.importOptions?.language?.bilingualHandling,
      intendedUse: 'personal',
      mediaId: media?.id,
      durationMs: media?.durationMs,
      initialText: parsed?.text,
      initialSegments: parsed ? toSegments(parsed) : undefined,
      ...(examPack && {
        series: examPackGroup(examPack).title,
        chapter: examPackTrackTitle(examPack),
      }),
    });
    if (input.collectionId)
      runtime.library.attachImportedMaterial(
        input.collectionId,
        created.material.id,
        examPack ? examPackSections(examPack) : undefined,
      );
    if (created.revision && commitDocument) commitDocument(created.revision.id);
    const warnings = parsed?.warnings.map((warning) => warning.message) ?? [];
    if (!parsed) warnings.push('已保存音频；可在材料页转写或补充原文。');
    if (!media) warnings.push('已保存原文；可在材料页附加音频。');
    const result = {
      materialId: created.material.id,
      revisionId: created.revision?.id,
      needsReview: true,
      warnings,
      ...(examPack && { examPack }),
    };
    runtime.store.put('localImports', key, result);
    runtime.store.put('sourceEvidence', created.material.id, {
      kind: 'local',
      taskId: job.id,
      mediaName: input.mediaName,
      documentName: input.documentName,
      mediaKind: input.mediaKind,
      importRuleId: input.importRuleId,
      importOptions: input.importOptions,
      ...(examPack && { examPack }),
    });
    return result;
  });
}
