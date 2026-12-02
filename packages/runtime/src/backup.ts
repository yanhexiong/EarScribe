import JSZip from 'jszip';
import { randomUUID, createHash } from 'node:crypto';
import { join, extname } from 'node:path';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { ParserRuleFileSchema } from './parser-rules.js';
import { z } from 'zod';
import type { AppState } from '@listening/contracts';
import type { RecordDecoder, SqliteStore } from '@listening/storage';
import { decodeStoredMedia } from './record-codecs/media.js';
import { decodeOriginalDocument } from './record-codecs/source-documents.js';
import { validateBackupArchive } from './backup-validation.js';
import {
  checkBackupSignal as checkSignal,
  collectZipStream,
  safeBackupName as safeName,
} from './backup-common.js';
import type { CancellableZipStream, StreamableZipEntry } from './backup-common.js';
export interface BackupRecord {
  id: string;
  filename: string;
  createdAt: string;
  size: number;
  downloadUrl: string;
}
interface Manifest {
  schemaVersion: 1;
  createdAt: string;
  snapshot: ReturnType<SqliteStore<AppState>['exportData']>;
  /** Absent in legacy archives; null means no custom parser configuration. */
  parserRules?: z.infer<typeof ParserRuleFileSchema> | null;
  assets: { directory: 'media' | 'documents'; filename: string; sha256: string; size: number }[];
}
interface BackupOperationOptions {
  signal?: AbortSignal;
  beforeCommit?: () => void;
}

function decodeSnapshotRecord<Value>(
  row: { collection: string; id: string; json: string },
  decoder: RecordDecoder<Value>,
): Value {
  let value: unknown;
  try {
    value = JSON.parse(row.json);
  } catch (error) {
    throw new Error(`备份记录 ${row.collection}/${row.id} JSON 格式无效`, { cause: error });
  }
  return decoder(value, { collection: row.collection, id: row.id, path: 'record' });
}

export class BackupService {
  constructor(
    readonly dir: string,
    readonly store: SqliteStore<AppState>,
  ) {}
  async create({ signal, beforeCommit }: BackupOperationOptions = {}): Promise<BackupRecord> {
    checkSignal(signal);
    const snapshot = this.store.exportData();
    const parserRulesBytes = await this.readParserRulesFile(signal);
    checkSignal(signal);
    const parserRules = parserRulesBytes === null ? null : this.parseRules(parserRulesBytes);
    const zip = new JSZip();
    const assets: Manifest['assets'] = [];
    for (const row of snapshot.records.filter((r) => r.collection === 'media')) {
      checkSignal(signal);
      const media = decodeSnapshotRecord(row, decodeStoredMedia);
      if (!safeName(media.filename)) throw new Error('无效媒体路径');
      const bytes = await readFile(join(this.dir, 'media', media.filename), { signal });
      checkSignal(signal);
      const hash = createHash('sha256').update(bytes).digest('hex');
      if (hash !== media.sha256) throw new Error('媒体校验失败');
      zip.file('media/' + media.filename, bytes);
      assets.push({
        directory: 'media',
        filename: media.filename,
        sha256: hash,
        size: bytes.length,
      });
    }
    for (const row of snapshot.records.filter((r) => r.collection === 'originalDocuments')) {
      checkSignal(signal);
      const doc = decodeSnapshotRecord(row, decodeOriginalDocument);
      if (!safeName(doc.filename)) throw new Error('无效文档路径');
      if (assets.some((a) => a.directory === 'documents' && a.filename === doc.filename)) continue;
      const bytes = await readFile(join(this.dir, 'documents', doc.filename), { signal });
      checkSignal(signal);
      const hash = createHash('sha256').update(bytes).digest('hex');
      zip.file('documents/' + doc.filename, bytes);
      assets.push({
        directory: 'documents',
        filename: doc.filename,
        sha256: hash,
        size: bytes.length,
      });
    }
    const createdAt = new Date().toISOString();
    zip.file(
      'manifest.json',
      JSON.stringify({
        schemaVersion: 1,
        createdAt,
        snapshot,
        assets,
        parserRules,
      } satisfies Manifest),
    );
    const expandedSize =
      assets.reduce((total, asset) => total + asset.size, 0) +
      Buffer.byteLength(
        JSON.stringify({ schemaVersion: 1, createdAt, snapshot, assets, parserRules }),
      );
    if (expandedSize > 1024 * 1024 * 1024) throw new Error('当前版本的完整备份上限为解压后 1 GB');
    checkSignal(signal);
    const bytes = await collectZipStream(
      zip.generateInternalStream({
        type: 'nodebuffer',
        compression: 'DEFLATE',
        compressionOptions: { level: 1 },
      }) as CancellableZipStream,
      signal,
    );
    if (bytes.length > 512 * 1024 * 1024) throw new Error('当前版本的压缩备份上限为 512 MB');
    checkSignal(signal);
    const id = randomUUID();
    const record = {
      id,
      filename: id + '.zip',
      createdAt,
      size: bytes.length,
      downloadUrl: `/api/v1/backups/${id}/download`,
    };
    const filename = join(this.dir, 'backups', record.filename);
    const temporary = filename + '.tmp';
    try {
      await writeFile(temporary, bytes, { mode: 0o600, signal });
      checkSignal(signal);
      beforeCommit?.();
      renameSync(temporary, filename);
      checkSignal(signal);
      beforeCommit?.();
      return this.store.put('backups', id, record);
    } catch (error) {
      await Promise.all(
        [unlink(temporary), unlink(filename)].map((remove) => remove.catch(() => {})),
      );
      this.store.remove('backups', id);
      throw error;
    }
  }
  async validate(bytes: Buffer, { signal }: BackupOperationOptions = {}) {
    const { manifest, media } = await validateBackupArchive(bytes, signal);
    const state = manifest.snapshot.state;
    const id = randomUUID();
    const restorePath = join(this.dir, 'restores', id + '.zip');
    const temporaryPath = restorePath + '.tmp';
    const info = {
      id,
      status: 'validated',
      createdAt: new Date().toISOString(),
      materialCount: state.materials.length,
      attemptCount: state.attempts.length,
      mediaCount: media.length,
      sourceCreatedAt: manifest.createdAt,
    };
    try {
      checkSignal(signal);
      await writeFile(temporaryPath, bytes, { mode: 0o600, signal });
      checkSignal(signal);
      renameSync(temporaryPath, restorePath);
      checkSignal(signal);
      this.store.put('restores', id, info);
      return info;
    } catch (error) {
      await Promise.all(
        [unlink(temporaryPath), unlink(restorePath)].map((remove) => remove.catch(() => {})),
      );
      this.store.remove('restores', id);
      throw error;
    }
  }
  async apply(id: string, { signal }: BackupOperationOptions = {}) {
    checkSignal(signal);
    if (!this.store.get('restores', id) || !safeName(id)) throw new Error('恢复任务不存在');
    this.store.transaction(() => {
      if (this.store.get('maintenance', 'active')) throw new Error('已有数据恢复正在进行');
      if (this.store.listRecordMetadata('jobs').some(({ record }) => record.status === 'running'))
        throw new Error('请等待正在处理的任务完成后恢复');
      this.store.put('maintenance', 'active', {
        startedAt: new Date().toISOString(),
        processId: process.pid,
      });
    });
    const written: string[] = [];
    let previousParserRules: Buffer | null | undefined;
    let replacedParserRules = false;
    try {
      const before = await this.create({ signal });
      checkSignal(signal);
      const archiveBytes = await readFile(join(this.dir, 'restores', id + '.zip'), { signal });
      checkSignal(signal);
      const zip = await JSZip.loadAsync(archiveBytes);
      checkSignal(signal);
      const manifestFile = zip.file('manifest.json');
      if (!manifestFile) throw new Error('缺少备份清单');
      const manifest = JSON.parse(
        (
          await collectZipStream(
            (manifestFile as StreamableZipEntry).internalStream('nodebuffer'),
            signal,
          )
        ).toString('utf8'),
      ) as Manifest;
      checkSignal(signal);
      if (manifest.parserRules !== undefined)
        previousParserRules = await this.readParserRulesFile(signal);
      checkSignal(signal);
      for (const row of manifest.snapshot.records.filter((r) => r.collection === 'media')) {
        checkSignal(signal);
        const media = decodeSnapshotRecord(row, decodeStoredMedia);
        const filename = `${id}-${media.sha256}${extname(media.filename)}`;
        const file = zip.file('media/' + media.filename);
        if (!file) throw new Error('备份缺少音频文件');
        const bytes = await collectZipStream(
          (file as StreamableZipEntry).internalStream('nodebuffer'),
          signal,
        );
        checkSignal(signal);
        const relativePath = 'media/' + filename;
        written.push(relativePath);
        await writeFile(join(this.dir, relativePath), bytes, { mode: 0o600, signal });
        checkSignal(signal);
        row.json = JSON.stringify({ ...media, filename });
      }
      for (const row of manifest.snapshot.records.filter(
        (r) => r.collection === 'originalDocuments',
      )) {
        checkSignal(signal);
        const doc = decodeSnapshotRecord(row, decodeOriginalDocument);
        const file = zip.file('documents/' + doc.filename);
        if (!file) throw new Error('备份缺少原始文档');
        const bytes = await collectZipStream(
          (file as StreamableZipEntry).internalStream('nodebuffer'),
          signal,
        );
        checkSignal(signal);
        const filename = `${id}-${createHash('sha256').update(bytes).digest('hex')}${extname(doc.filename)}`;
        const relativePath = 'documents/' + filename;
        written.push(relativePath);
        await writeFile(join(this.dir, 'documents', filename), bytes, {
          mode: 0o600,
          signal,
        });
        checkSignal(signal);
        row.json = JSON.stringify({ ...doc, filename });
      }
      checkSignal(signal);
      this.store.transaction(() => {
        checkSignal(signal);
        this.store.replaceData(manifest.snapshot);
        this.store.put('backups', before.id, before);
        if (manifest.parserRules !== undefined) {
          const rules =
            manifest.parserRules === null
              ? null
              : this.parseRules(Buffer.from(JSON.stringify(manifest.parserRules)));
          this.replaceParserRulesFile(rules === null ? null : Buffer.from(JSON.stringify(rules)));
          replacedParserRules = true;
        }
      });
      return { restored: true, beforeBackupId: before.id };
    } catch (error) {
      if (replacedParserRules && previousParserRules !== undefined)
        this.replaceParserRulesFile(previousParserRules);
      await Promise.all(written.map((name) => unlink(join(this.dir, name)).catch(() => {})));
      throw error;
    } finally {
      this.store.remove('maintenance', 'active');
    }
  }

  private parseRules(bytes: Buffer) {
    if (bytes.length > 1024 * 1024) throw new Error('解析规则文件超过 1 MB');
    return ParserRuleFileSchema.parse(JSON.parse(bytes.toString('utf8')));
  }

  private async readParserRulesFile(signal?: AbortSignal): Promise<Buffer | null> {
    try {
      return await readFile(join(this.dir, 'parser-rules.json'), { signal });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  private replaceParserRulesFile(bytes: Buffer | null): void {
    const path = join(this.dir, 'parser-rules.json');
    if (bytes === null) {
      try {
        unlinkSync(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      return;
    }
    const temporary = join(this.dir, 'tmp', 'restore-rules-' + randomUUID() + '.json');
    try {
      writeFileSync(temporary, bytes, { mode: 0o600 });
      renameSync(temporary, path);
    } finally {
      try {
        unlinkSync(temporary);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }
}
