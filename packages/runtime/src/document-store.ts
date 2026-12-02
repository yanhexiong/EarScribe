import { createHash } from 'node:crypto';
import { extname, join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import type { ParsedDocument } from '@listening/materials';
import type { NewSegmentInput } from '@listening/contracts';
import type { Runtime } from './runtime.js';
export function toSegments(document: ParsedDocument): NewSegmentInput[] {
  return document.segments.map((s) => ({
    text: s.text,
    textStartOffset: s.startOffset,
    textEndOffset: s.endOffset,
    timeStartMs: s.timeStartMs,
    timeEndMs: s.timeEndMs,
    alignmentStatus: s.alignmentStatus,
    ...(document.filename && /\.(?:srt|vtt|ass|ssa)$/iu.test(document.filename)
      ? { translationOrigin: { kind: 'subtitle_file' as const, fileName: document.filename } }
      : {}),
    excludedFromExercises: s.excludedFromExercises ?? Boolean(s.metadata),
    ...(s.metadata ? { metadata: s.metadata } : {}),
  }));
}
/** Stage bytes before opening a synchronous domain transaction. */
export async function prepareDocument(
  runtime: Runtime,
  document: ParsedDocument,
  original?: { bytes: Uint8Array; filename: string },
) {
  let name: string | undefined;
  if (original) {
    name =
      createHash('sha256').update(original.bytes).digest('hex') +
      extname(original.filename).toLowerCase();
    await writeFile(join(runtime.dir, 'documents', name), original.bytes, { mode: 0o600 });
  }
  return (revisionId: string) => {
    runtime.store.put('documents', revisionId, document);
    if (original && name)
      runtime.store.put('originalDocuments', revisionId, {
        filename: name,
        originalName: original.filename,
      });
  };
}
export async function persistDocument(
  runtime: Runtime,
  revisionId: string,
  document: ParsedDocument,
  original?: { bytes: Uint8Array; filename: string },
  beforeCommit?: () => void,
) {
  const commit = await prepareDocument(runtime, document, original);
  runtime.store.transaction(() => {
    beforeCommit?.();
    commit(revisionId);
  });
}
