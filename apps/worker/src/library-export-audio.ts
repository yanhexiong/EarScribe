import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runtimeRecordDecoders } from '@listening/runtime';
import type { LibraryExportContext } from './library-export-context.js';

export async function appendExportAudio(context: LibraryExportContext): Promise<void> {
  const { runtime, options, parts, scratch, zip } = context;
  const silence = join(scratch, 'silence.wav');
  if (options.audio.pauseSeconds)
    await context.runTool([
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=44100:cl=mono',
      '-t',
      String(options.audio.pauseSeconds),
      silence,
    ]);

  for (const part of parts) {
    context.active();
    context.progress('audio', '切割音频', `第 ${part.index} / ${parts.length} 次`);
    const files: string[] = [];
    const originals: string[] = [];
    for (const [index, sentence] of part.sentences.entries()) {
      context.active();
      const media = runtime.store.get('media', sentence.mediaId, runtimeRecordDecoders.media);
      if (!media) throw new Error('导出源音频不存在');
      const base = join(scratch, `${part.index}-${index}`);
      const original = `${base}-original.wav`;
      const processed = `${base}.wav`;
      await context.runTool([
        '-ss',
        String(sentence.segment.timeStartMs! / 1000),
        '-i',
        join(runtime.dir, 'media', media.filename),
        '-t',
        String((sentence.segment.timeEndMs! - sentence.segment.timeStartMs!) / 1000),
        '-vn',
        '-ar',
        '44100',
        '-ac',
        '1',
        original,
      ]);
      await context.runTool(['-i', original, '-af', `atempo=${options.audio.speed}`, processed]);
      originals.push(original);
      for (let repeat = 0; repeat < options.audio.repeat; repeat++) files.push(processed);
      if (options.audio.pauseSeconds) files.push(silence);
      if (options.audio.sentenceClips) {
        const clip = `${base}.mp3`;
        await concatExportAudio(context, [processed], clip);
        zip.file(
          `sentences/${String(part.index).padStart(2, '0')}/${String(index + 1).padStart(3, '0')}.mp3`,
          await readFile(clip),
        );
      }
    }
    const output = join(scratch, 'part.mp3');
    await concatExportAudio(context, files, output);
    zip.file(`audio/${part.audioFileName}`, await readFile(output));
    if (options.audio.includeOriginal) {
      await concatExportAudio(context, originals, output);
      zip.file(`original/${part.audioFileName}`, await readFile(output));
    }
    for (const file of new Set([...files, ...originals]))
      if (file !== silence) await rm(file, { force: true });
  }
}

async function concatExportAudio(
  context: LibraryExportContext,
  files: string[],
  output: string,
): Promise<void> {
  const list = join(context.scratch, 'concat.txt');
  await writeFile(list, files.map((file) => `file '${file.replace(/'/g, "'\\''")}'`).join('\n'));
  await context.runTool([
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    list,
    '-c:a',
    'libmp3lame',
    '-b:a',
    '128k',
    output,
  ]);
}
