import { statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { DomainError } from '@listening/domain';
import { dataDirectory, extensionsDirectory, findExecutable } from '@listening/platform';

const require = createRequire(import.meta.url);
export const MEDIA_TOOLS = ['ffmpeg', 'ffprobe'] as const;
export const COMPONENT_SETTINGS = '/settings#components';
type MediaTool = (typeof MEDIA_TOOLS)[number];

export function mediaToolFile(tool: MediaTool) {
  return process.platform === 'win32' ? `${tool}.exe` : tool;
}

export function mediaToolsDirectory(dir: string) {
  return (
    [join(extensionsDirectory(), 'ffmpeg'), join(dir, 'runtime-components', 'ffmpeg')].find(
      (path) => MEDIA_TOOLS.some((tool) => fileSize(join(path, mediaToolFile(tool)))),
    ) ?? join(extensionsDirectory(), 'ffmpeg')
  );
}

export function fileSize(path: string): number | undefined {
  try {
    const info = statSync(path, { throwIfNoEntry: false });
    return info?.isFile() ? info.size : undefined;
  } catch {
    return undefined;
  }
}

export function resolveMediaTool(tool: MediaTool, dir = dataDirectory()) {
  const name = `LISTENING_${tool.toUpperCase()}`;
  // Preserve support for command wrappers and the original override names.
  const override = process.env[`${name}_BIN`] || process.env[name];
  if (override) return { path: override, source: 'system' as const };
  for (const root of [
    join(extensionsDirectory(), 'ffmpeg'),
    join(dir, 'runtime-components', 'ffmpeg'),
  ]) {
    const managed = join(root, mediaToolFile(tool));
    if (fileSize(managed)) return { path: managed, source: 'managed' as const };
  }
  const customPath = findExecutable(tool, [], {
    allowedExtensions: process.platform === 'win32' ? ['.exe'] : [''],
  });
  if (customPath) return { path: customPath, source: 'system' as const };
  if (process.env.LISTENING_DESKTOP === '1') return null;
  try {
    const entry: { path: string } = require(`@${tool}-installer/${tool}`);
    if (fileSize(entry.path)) return { path: entry.path, source: 'system' as const };
  } catch {
    // Source checkouts can omit the npm installers as well.
  }
  return null;
}

export function componentRequired(componentId: string, name: string, action = '下载'): never {
  throw new DomainError(
    'validation_error',
    `尚未安装${name}，请前往「设置与备份 → 扩展组件与本地依赖」${action}。`,
    { componentId, settingsPath: COMPONENT_SETTINGS },
  );
}

export function mediaTool(tool: MediaTool, dir?: string) {
  const entry = resolveMediaTool(tool, dir);
  if (!entry) componentRequired('ffmpeg', '媒体处理工具（FFmpeg / FFprobe）');
  return entry.path;
}

export function requireMediaTools(dir: string) {
  for (const tool of MEDIA_TOOLS) mediaTool(tool, dir);
}
