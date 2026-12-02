import { decodeShortcutOverrides } from '@listening/contracts';
import JSZip from 'jszip';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { DomainError } from '@listening/domain';
import type { BackupManifestInput } from './backup-input-validation.js';
import { decodeStoredAudioRegionReport } from './audio-region-store.js';
import { ParserRuleFileSchema } from './parser-rules.js';
import { textProcessingConfigSchema } from './text-processing-config.js';
import { materialProcessingOptionsSchema } from './material-processing-options.js';
import { decodeStoredMedia } from './record-codecs/media.js';
import { decodeOriginalDocument } from './record-codecs/source-documents.js';
import { decodeImportRuleRecord } from './import-rules.js';
import {
  invalidBackup,
  parseBackupManifestText,
  parseBackupRecordJson,
} from './backup-input-validation.js';
import {
  checkBackupSignal,
  collectZipStream,
  safeBackupName,
  yieldToBackupEventLoop,
} from './backup-common.js';
import type { StreamableZipEntry } from './backup-common.js';

export interface ValidatedBackupArchive {
  manifest: BackupManifestInput;
  media: ReturnType<typeof decodeStoredMedia>[];
  originalDocuments: ReturnType<typeof decodeOriginalDocument>[];
}

interface ArchiveContents {
  zip: JSZip;
  manifest: BackupManifestInput;
}

export async function validateBackupArchive(
  bytes: Buffer,
  signal?: AbortSignal,
): Promise<ValidatedBackupArchive> {
  const { zip, manifest } = await readBackupArchive(bytes, signal);
  await validateBackupState(manifest, signal);
  const records = await validateSnapshotRecords(manifest, signal);
  await validateArchiveAssets(zip, manifest, records, signal);
  return { manifest, ...records };
}

async function readBackupArchive(bytes: Buffer, signal?: AbortSignal): Promise<ArchiveContents> {
  checkBackupSignal(signal);
  if (bytes.length > 512 * 1024 * 1024) throw invalidBackup('备份文件超过 512 MB');
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch (error) {
    checkBackupSignal(signal);
    throw new DomainError('validation_error', '备份文件不是有效的 ZIP 压缩包');
  }
  checkBackupSignal(signal);
  let expanded = 0;
  let entryIndex = 0;
  for (const entry of Object.values(zip.files)) {
    if (entryIndex++ % 128 === 0) await yieldToBackupEventLoop(signal);
    else checkBackupSignal(signal);
    if (entry.name.includes('..') || entry.name.startsWith('/') || entry.name.includes('\\'))
      throw invalidBackup('备份包含非法路径');
    expanded +=
      (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
  }
  if (expanded > 1024 * 1024 * 1024) throw invalidBackup('备份解压后数据超过 1 GB 限制');
  const manifestFile = zip.file('manifest.json');
  if (!manifestFile) throw invalidBackup('备份中缺少 manifest.json 清单');
  const manifest = parseBackupManifestText(
    (
      await collectZipStream(
        (manifestFile as StreamableZipEntry).internalStream('nodebuffer'),
        signal,
      )
    ).toString('utf8'),
  );
  checkBackupSignal(signal);
  if (
    manifest.schemaVersion !== 1 ||
    manifest.snapshot?.schemaVersion !== 1 ||
    manifest.snapshot.state?.schemaVersion !== 1
  )
    throw invalidBackup('不支持的备份版本');
  return { zip, manifest };
}

async function validateBackupState(
  manifest: BackupManifestInput,
  signal?: AbortSignal,
): Promise<void> {
  const state = manifest.snapshot.state;
  if (state.translations !== undefined) {
    const keys = new Set<string>();
    for (let index = 0; index < state.translations.length; index++) {
      if (index % 128 === 0) await yieldToBackupEventLoop(signal);
      const translation = state.translations[index]!;
      const key = translation.revisionId + ':' + translation.segmentId;
      if (
        keys.has(key) ||
        typeof translation.revisionId !== 'string' ||
        typeof translation.segmentId !== 'string' ||
        !state.segments.some(
          (segment) =>
            segment.id === translation.segmentId && segment.revisionId === translation.revisionId,
        ) ||
        typeof translation.text !== 'string' ||
        !translation.text.trim() ||
        typeof translation.source !== 'string' ||
        !['subtitle', 'model', 'user'].includes(translation.source) ||
        typeof translation.version !== 'number' ||
        !Number.isSafeInteger(translation.version) ||
        translation.version < 1 ||
        typeof translation.updatedAt !== 'string' ||
        !Number.isFinite(Date.parse(translation.updatedAt))
      )
        throw invalidBackup('备份译文引用或内容无效');
      keys.add(key);
    }
  }
  if (manifest.parserRules != null) {
    const encoded = JSON.stringify(manifest.parserRules);
    if (Buffer.byteLength(encoded) > 1024 * 1024) throw invalidBackup('备份解析规则超过 1 MB 限制');
    if (!ParserRuleFileSchema.safeParse(manifest.parserRules).success)
      throw invalidBackup('备份解析规则格式无效');
  }
  if (state.learners.length !== 1 || state.learners[0]?.id !== 'local')
    throw invalidBackup('备份学习者身份不匹配');
}

async function validateSnapshotRecords(
  manifest: BackupManifestInput,
  signal?: AbortSignal,
): Promise<Pick<ValidatedBackupArchive, 'media' | 'originalDocuments'>> {
  const allowed = new Set([
    'media',
    'preferences',
    'shortcuts',
    'candidates',
    'summaries',
    'documents',
    'originalDocuments',
    'alignments',
    'sourceEvidence',
    'textProcessing',
    'materialProcessingOptions',
    'processingReports',
    'audioRegions',
    'importRules',
    'events',
  ]);
  const media: ValidatedBackupArchive['media'] = [];
  const originalDocuments: ValidatedBackupArchive['originalDocuments'] = [];
  for (let index = 0; index < manifest.snapshot.records.length; index++) {
    if (index % 128 === 0) await yieldToBackupEventLoop(signal);
    const row = manifest.snapshot.records[index]!;
    if (!allowed.has(row.collection) || typeof row.id !== 'string' || typeof row.json !== 'string')
      throw invalidBackup('备份包含不支持的数据类型');
    const record = parseBackupRecordJson(row.json, row.collection, row.id);
    if (row.collection === 'importRules') {
      try {
        if (decodeImportRuleRecord(record).id !== row.id) throw new Error('Rule ID mismatch');
      } catch {
        throw invalidBackup('备份导入规则格式无效');
      }
    }
    validateSnapshotRecord(row.collection, row.id, record, manifest, media, originalDocuments);
  }
  return { media, originalDocuments };
}

function validateSnapshotRecord(
  collection: string,
  id: string,
  record: unknown,
  manifest: BackupManifestInput,
  media: ValidatedBackupArchive['media'],
  originalDocuments: ValidatedBackupArchive['originalDocuments'],
): void {
  if (collection === 'shortcuts' && (id !== 'local' || !decodeShortcutOverrides(record)))
    throw invalidBackup('备份快捷键设置无效或包含冲突');
  if (collection === 'audioRegions') {
    let report;
    try {
      report = decodeStoredAudioRegionReport(record);
    } catch (error) {
      if (error instanceof z.ZodError) throw invalidBackup('备份音频区间数据格式无效');
      throw error;
    }
    if (report.mediaId !== id) throw invalidBackup('备份音频区间的媒体标识无效');
  }
  if (collection === 'textProcessing') {
    if (id !== 'config') throw invalidBackup('备份文字处理配置标识无效');
    if (!textProcessingConfigSchema.safeParse(record).success)
      throw invalidBackup('备份文字处理配置格式无效');
  }
  if (collection === 'materialProcessingOptions') {
    if (!manifest.snapshot.state.materialRevisions.some((revision) => revision.id === id))
      throw invalidBackup('备份材料处理参数没有对应文本版本');
    if (!materialProcessingOptionsSchema.safeParse(record).success)
      throw invalidBackup('备份材料处理参数格式无效');
  }
  if (collection === 'media') {
    const parsed = decodeStoredMediaInput(record);
    const item = decodeStoredMedia(parsed, { collection, id, path: 'record' });
    if (item.id !== id) throw invalidBackup('备份媒体记录标识不匹配');
    media.push(item);
  }
  if (collection === 'originalDocuments') {
    const parsed = decodeOriginalDocumentInput(record);
    originalDocuments.push(decodeOriginalDocument(parsed, { collection, id, path: 'record' }));
  }
}

async function validateArchiveAssets(
  zip: JSZip,
  manifest: BackupManifestInput,
  records: Pick<ValidatedBackupArchive, 'media' | 'originalDocuments'>,
  signal?: AbortSignal,
): Promise<void> {
  const seen = new Set<string>();
  for (let index = 0; index < manifest.assets.length; index++) {
    if (index % 128 === 0) await yieldToBackupEventLoop(signal);
    const asset = manifest.assets[index]!;
    if (
      !['media', 'documents'].includes(asset.directory) ||
      !safeBackupName(asset.filename) ||
      seen.has(asset.directory + '/' + asset.filename)
    )
      throw invalidBackup('备份媒体名称无效');
    seen.add(asset.directory + '/' + asset.filename);
    const file = zip.file(asset.directory + '/' + asset.filename);
    if (!file) throw invalidBackup('备份缺少媒体文件');
    const data = await collectZipStream(
      (file as StreamableZipEntry).internalStream('nodebuffer'),
      signal,
    );
    checkBackupSignal(signal);
    if (
      data.length !== asset.size ||
      createHash('sha256').update(data).digest('hex') !== asset.sha256
    )
      throw invalidBackup('备份媒体文件校验失败');
  }
  validateAssetReferences(manifest, records, signal);
}

function validateAssetReferences(
  manifest: BackupManifestInput,
  records: Pick<ValidatedBackupArchive, 'media' | 'originalDocuments'>,
  signal?: AbortSignal,
): void {
  const { media, originalDocuments } = records;
  if (
    media.some(
      (item) =>
        !manifest.assets.some(
          (asset) =>
            asset.directory === 'media' &&
            asset.filename === item.filename &&
            asset.sha256 === item.sha256,
        ),
    )
  )
    throw invalidBackup('媒体清单不完整');
  checkBackupSignal(signal);
  for (const document of originalDocuments)
    if (
      !manifest.assets.some(
        (asset) => asset.directory === 'documents' && asset.filename === document.filename,
      )
    )
      throw invalidBackup('原始文档清单不完整');
  if (
    manifest.snapshot.state.materials.some(
      (material) => material.mediaId && !media.some((item) => item.id === material.mediaId),
    )
  )
    throw invalidBackup('材料引用的音频不存在于备份中');
}

const storedMediaInputSchema = z
  .object({
    id: z.string().min(1),
    originalName: z.string().min(1),
    filename: z.string().min(1),
    mimeType: z.string().min(1),
    durationMs: z.number().int().safe().nonnegative(),
    size: z.number().int().safe().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    createdAt: z.string().refine((value) => Number.isFinite(Date.parse(value))),
  })
  .passthrough();

const originalDocumentInputSchema = z
  .object({
    filename: z.string().min(1),
    originalName: z.string().min(1).optional(),
  })
  .passthrough();

function decodeStoredMediaInput(record: unknown): z.infer<typeof storedMediaInputSchema> {
  const parsed = storedMediaInputSchema.safeParse(record);
  if (!parsed.success) throw invalidBackup('备份媒体记录格式无效');
  return parsed.data;
}

function decodeOriginalDocumentInput(record: unknown): z.infer<typeof originalDocumentInputSchema> {
  const parsed = originalDocumentInputSchema.safeParse(record);
  if (!parsed.success) throw invalidBackup('备份原始文档记录格式无效');
  return parsed.data;
}
