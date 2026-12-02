import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeHandoutDocx, projectRoot } from '@listening/runtime';
import type { LibraryExportContext } from './library-export-context.js';

export async function appendExportDocuments(context: LibraryExportContext): Promise<void> {
  context.progress('document', '生成讲义与答案');
  await addDocument(context, '讲义');
  if (context.options.document.answers === 'separate') await addDocument(context, '答案', true);
}

async function addDocument(
  context: LibraryExportContext,
  name: string,
  answers = false,
): Promise<void> {
  const bytes = await makeHandoutDocx(context.options, context.parts, answers);
  if (context.options.document.format === 'docx') {
    context.zip.file(`${name}.docx`, bytes);
    return;
  }
  const docxPath = join(context.scratch, `${name}.docx`);
  const pdfPath = join(context.scratch, `${name}.pdf`);
  await writeFile(docxPath, bytes);
  try {
    await context.runPdfExport(join(projectRoot(), 'scripts', 'export-pdf.py'), docxPath, pdfPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw new Error(
        'PDF 导出依赖未安装，请运行 node --experimental-strip-types scripts/setup-export-documents.mjs。',
      );
    throw error;
  }
  context.zip.file(`${name}.pdf`, await readFile(pdfPath));
}
