import type { TranslationImportCue, TranslationImportSource } from '@listening/contracts';
import { splitSourceChinese } from '@listening/contracts';
import type { TextParserPort } from '@listening/materials';
import { downloadVideoCaptionTrack } from '@listening/runtime';

/** Parse a subtitle file or exact platform track and retain only its Chinese layer. */
export async function parseTranslationSubtitle(
  parser: TextParserPort,
  source: Extract<TranslationImportSource, { kind: 'subtitle_file' | 'caption_track' }>,
  sourceUrl: string | null,
  dataDir: string,
  signal: AbortSignal,
): Promise<TranslationImportCue[]> {
  const input = await subtitleContent(source, sourceUrl, dataDir, signal);
  const document = await parser.parse({
    content: input.content,
    filename: input.filename,
    format: 'auto',
  });
  return document.segments.flatMap((segment) => {
    const text = splitSourceChinese(segment.text).chinese.trim();
    if (!text) return [];
    return [
      {
        text,
        timeStartMs: segment.timeStartMs,
        timeEndMs: segment.timeEndMs,
      },
    ];
  });
}

async function subtitleContent(
  source: Extract<TranslationImportSource, { kind: 'subtitle_file' | 'caption_track' }>,
  sourceUrl: string | null,
  dataDir: string,
  signal: AbortSignal,
): Promise<{ content: string | Uint8Array; filename: string }> {
  if (source.kind === 'subtitle_file') return { content: source.text, filename: source.fileName };
  if (!sourceUrl) throw new Error('材料没有可用的平台视频来源链接，无法读取字幕轨。');
  const caption = await downloadVideoCaptionTrack(sourceUrl, source, dataDir, { signal });
  return { content: caption.bytes, filename: `caption.${caption.format}` };
}
