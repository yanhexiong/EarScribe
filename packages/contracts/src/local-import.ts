/** Shared file policy for upload forms, API validation, and processing adapters. */
export const localImportPolicy = {
  audio: {
    label: '音频',
    extensions: ['mp3', 'm4a', 'wav', 'ogg', 'flac', 'aac', 'opus'],
    maxBytes: 256 * 1024 * 1024,
  },
  video: {
    label: '视频',
    extensions: ['mp4', 'webm', 'mov', 'mkv', 'avi'],
    maxBytes: 256 * 1024 * 1024,
  },
  subtitle: { label: '字幕', extensions: ['srt', 'vtt', 'ass', 'ssa'], maxBytes: 50 * 1024 * 1024 },
  document: {
    label: '文字文档',
    extensions: ['txt', 'html', 'htm', 'pdf', 'epub'],
    maxBytes: 50 * 1024 * 1024,
  },
} as const;
export type LocalFileKind = keyof typeof localImportPolicy;
export type LocalTextFormat = 'auto' | 'text' | 'srt' | 'vtt' | 'ass' | 'html' | 'pdf' | 'epub';
export interface LocalImportInput {
  title: string;
  collectionId?: string | null;
  language: string;
  format: LocalTextFormat;
  text?: string;
  mediaKind?: 'audio' | 'video';
  mediaUpload?: string;
  documentUpload?: string;
  mediaName?: string;
  documentName?: string;
  examPackPath?: string;
}
export function localFileExtension(name: string): string {
  return name.split('.').at(-1)?.toLowerCase() ?? '';
}
export function validateLocalFile(kind: LocalFileKind, name: string, size: number): string | null {
  const rule = localImportPolicy[kind];
  if (!(rule.extensions as readonly string[]).includes(localFileExtension(name)))
    return `${rule.label}支持 ${rule.extensions.map((value) => value.toUpperCase()).join('、')} 格式。`;
  if (size <= 0) return '不能上传空文件。';
  if (size > rule.maxBytes) return `${rule.label}文件不能超过 ${rule.maxBytes / 1024 / 1024} MB。`;
  return null;
}
