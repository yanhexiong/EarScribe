import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LibraryExportContext } from './library-export-context.js';

export async function writeLibraryExport(context: LibraryExportContext) {
  const { runtime, exportId, record, options, parts, scratch, zip } = context;
  const missing = parts
    .flatMap((part) => part.sentences)
    .filter((sentence) => !sentence.translation).length;
  if (options.translation.include !== 'none' && missing)
    record.warnings.push(`${missing} 句缺少中文翻译，已留空。`);
  zip.file('说明.txt', [`标题：${options.document.title}`, ...new Set(record.warnings)].join('\n'));
  context.progress('package', '打包下载文件');
  context.active();
  await mkdir(join(runtime.dir, 'exports'), { recursive: true, mode: 0o700 });
  const temporaryPath = join(scratch, 'export.zip');
  await writeFile(
    temporaryPath,
    await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
    { mode: 0o600 },
  );
  const sizeBytes = (await stat(temporaryPath)).size;
  context.active();
  const outputPath = join(runtime.dir, 'exports', `${exportId}.zip`);
  await rename(temporaryPath, outputPath);
  try {
    runtime.store.transaction(() => {
      context.active();
      runtime.store.put('exports', exportId, {
        ...record,
        status: 'succeeded',
        completedAt: new Date().toISOString(),
        fileName: record.title.replace(/[<>:"/\\|?*]/g, '-') + '.zip',
        sizeBytes,
      });
    });
  } catch (error) {
    await rm(outputPath, { force: true });
    throw error;
  }
  return {
    exportId,
    partCount: parts.length,
    warnings: [...new Set(record.warnings)],
  };
}
