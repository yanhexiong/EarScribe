import { randomUUID, createHash } from 'node:crypto';
import { createWriteStream, createReadStream } from 'node:fs';
import { mkdir, unlink, stat } from 'node:fs/promises';
import { join, basename, extname } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { localImportPolicy, validateLocalFile, type LocalFileKind } from '@listening/contracts';
import type { Runtime } from './runtime.js';
import type { Job } from './jobs.js';
import { DomainError } from '@listening/domain';
import { decodeImportAsset } from './record-codecs/records.js';

export interface ImportAsset {
  id: string;
  filename: string;
  originalName: string;
  kind: LocalFileKind;
  size: number;
  sha256: string;
  taskId?: string;
  createdAt: string;
}
export async function saveImportAsset(
  runtime: Runtime,
  stream: Readable,
  name: string,
  kind: LocalFileKind,
): Promise<ImportAsset> {
  const filename = randomUUID() + extname(name).toLowerCase();
  const originalName = name.replace(/\\/g, '/').split('/').at(-1)!.slice(0, 255);
  const formatError = validateLocalFile(kind, originalName, 1);
  if (formatError) {
    stream.resume();
    throw new DomainError('validation_error', formatError);
  }
  await mkdir(join(runtime.dir, 'imports'), { recursive: true, mode: 0o700 });
  const path = join(runtime.dir, 'imports', filename);
  const hash = createHash('sha256');
  let size = 0;
  try {
    await pipeline(
      stream,
      new Transform({
        transform(chunk, _encoding, callback) {
          size += chunk.length;
          if (size > localImportPolicy[kind].maxBytes)
            return callback(new DomainError('validation_error', '上传文件超过大小限制'));
          hash.update(chunk);
          callback(null, chunk);
        },
      }),
      createWriteStream(path, { flags: 'wx', mode: 0o600 }),
    );
    const error = validateLocalFile(kind, originalName, size);
    if (error) throw new DomainError('validation_error', error);
    const asset: ImportAsset = {
      id: randomUUID(),
      filename,
      originalName,
      kind,
      size,
      sha256: hash.digest('hex'),
      createdAt: new Date().toISOString(),
    };
    return runtime.store.put('importAssets', asset.id, asset);
  } catch (error) {
    await unlink(path).catch(() => undefined);
    throw error;
  }
}
export async function readImportAsset(
  runtime: Runtime,
  id: string,
  taskId: string,
): Promise<{ asset: ImportAsset; path: string }> {
  const asset = runtime.store.get('importAssets', id, decodeImportAsset);
  if (!asset || asset.taskId !== taskId) throw new Error('任务的上传文件不存在，请更换文件后重启');
  if (
    asset.filename !== basename(asset.filename) ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(asset.filename)
  )
    throw new Error('无效的上传文件引用');
  const path = join(runtime.dir, 'imports', asset.filename);
  const details = await stat(path);
  if (!details.isFile() || details.size !== asset.size)
    throw new Error('上传文件不完整，请重新上传');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (hash.digest('hex') !== asset.sha256) throw new Error('上传文件校验失败，请重新上传');
  return { asset, path };
}
export async function removeImportAsset(runtime: Runtime, id: string) {
  const asset = runtime.store.get('importAssets', id, decodeImportAsset);
  if (!asset) return;
  if (asset.filename === basename(asset.filename))
    await unlink(join(runtime.dir, 'imports', asset.filename)).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      },
    );
  runtime.store.remove('importAssets', id);
}
export async function releaseImportAssetsForTask(runtime: Runtime, task: Job): Promise<void> {
  for (const asset of runtime.store
    .list('importAssets', decodeImportAsset)
    .filter((item) => item.taskId === task.id))
    await removeImportAsset(runtime, asset.id);
}
