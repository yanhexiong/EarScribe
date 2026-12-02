import { lstat, mkdir, opendir, realpath, rename, rm } from 'node:fs/promises';
import { basename, isAbsolute, join, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DomainError } from '@listening/domain';
import { extensionsDirectory, legacyCacheDirectories } from '@listening/platform';

function outside(root: string, target: string) {
  const rel = relative(root, target);
  return !rel || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel);
}

/** Refuse junctions and symlinks on every path to a managed component. */
export async function managedComponentPath(dir: string, target: string) {
  const roots = [extensionsDirectory(), ...legacyCacheDirectories(dir), dir];
  const root = roots.find((candidate) => !outside(candidate, target));
  if (!root) throw new DomainError('validation_error', '只能管理受管扩展目录内的组件。');
  const rootInfo = await lstat(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (rootInfo?.isSymbolicLink())
    throw new DomainError('validation_error', '组件目录不能使用文件夹链接。');
  let cursor = rootInfo ? await realpath(root) : root;
  for (const name of relative(root, target).split(/[\\/]/)) {
    cursor = join(cursor, name);
    const info = await lstat(cursor).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (info?.isSymbolicLink())
      throw new DomainError('validation_error', '组件目录不能使用文件夹链接。');
  }
  return cursor;
}

export async function componentBytes(path: string): Promise<number> {
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (info?.isFile()) return info.size;
  if (!info?.isDirectory() || info.isSymbolicLink()) return 0;
  let bytes = 0;
  for await (const entry of await opendir(path)) {
    if (!entry.isSymbolicLink()) bytes += await componentBytes(join(path, entry.name));
  }
  return bytes;
}

export async function componentRoot(dir: string) {
  const root = extensionsDirectory();
  await managedComponentPath(dir, join(root, '.component'));
  await mkdir(root, { recursive: true, mode: 0o700 });
  return root;
}

export async function publishComponent(directory: string, staging: string, target: string) {
  const retired = join(directory, `.${basename(target)}-retired-${randomUUID()}`);
  const hadTarget = await rename(target, retired).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    },
  );
  try {
    await rename(staging, target);
  } catch (error) {
    if (hadTarget) await rename(retired, target);
    throw error;
  }
  if (hadTarget) await rm(retired, { recursive: true, force: true });
}
