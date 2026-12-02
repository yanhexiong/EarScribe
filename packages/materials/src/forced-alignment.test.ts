import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ParsedDocument, ParsedTextSegment, SourceAnchor } from './types.js';
import { createEchogardenAligner } from './forced-alignment.js';

const tempDirs: string[] = [];

function makeDocument(segmentTexts: string[]): ParsedDocument {
  const id = 'forced-alignment-fixture';
  const chapterId = `${id}:chapter:0`;
  const textParts: string[] = [];
  const segments: ParsedTextSegment[] = [];
  let textLength = 0;

  for (const [ordinal, segmentText] of segmentTexts.entries()) {
    if (ordinal > 0) {
      textParts.push('\n\n');
      textLength += 2;
    }
    const startOffset = textLength;
    textParts.push(segmentText);
    textLength += segmentText.length;
    const endOffset = textLength;
    const paragraphId = `${id}:paragraph:${ordinal}`;
    const sourceAnchor: SourceAnchor = {
      kind: 'paragraph',
      ordinal,
      sourceId: null,
      pageNumber: null,
      href: null,
      startOffset,
      endOffset,
    };
    segments.push({
      id: `${id}:segment:${ordinal}`,
      chapterId,
      paragraphId,
      ordinal,
      text: segmentText,
      startOffset,
      endOffset,
      timeStartMs: null,
      timeEndMs: null,
      alignmentStatus: 'unmatched',
      confidence: null,
      evidence: [],
      sourceAnchor,
    });
  }

  const text = textParts.join('');
  return {
    schemaVersion: 1,
    id,
    format: 'text',
    filename: null,
    mimeType: 'text/plain',
    sourceUrl: null,
    title: null,
    originalText: text,
    text,
    chapters: [],
    paragraphs: segments.map((segment) => ({
      id: segment.paragraphId,
      chapterId,
      ordinal: segment.ordinal,
      startOffset: segment.startOffset,
      endOffset: segment.endOffset,
      sourceAnchor: segment.sourceAnchor,
    })),
    segments,
    warnings: [],
  };
}

const ALIGNING_SCRIPT = String.raw`
let raw = '';
for await (const chunk of process.stdin) raw += chunk;
const request = JSON.parse(raw);
const segmenter = new Intl.Segmenter('en', { granularity: 'word' });
const words = [...segmenter.segment(request.transcript)].filter((part) => part.isWordLike);
const zeroFirst = request.transcript.startsWith('Wait');
const wordTimeline = words.map((part, index) => {
  const startTime = 0.5 + index * 0.5;
  return {
    type: 'word',
    text: part.segment,
    startTime: zeroFirst && index === 0 ? startTime : startTime,
    endTime: zeroFirst && index === 0 ? startTime : startTime + 0.3,
    startOffsetUtf16: part.index,
    endOffsetUtf16: part.index + part.segment.length,
    confidence: 0.9,
  };
});
const timeline = [{ type: 'segment', text: request.transcript, startTime: 0.2, endTime: 4.8 }];
process.stdout.write(JSON.stringify({
  schemaVersion: 1,
  engine: 'echogarden-3.4.0-dtw',
  transcript: request.transcript,
  timeline,
  wordTimeline,
}));
`;

async function fixtureScript(
  contents = ALIGNING_SCRIPT,
): Promise<{ directory: string; scriptPath: string }> {
  const directory = await mkdtemp(join(tmpdir(), 'listening-echogarden-test-'));
  tempDirs.push(directory);
  const scriptPath = join(directory, 'fake-aligner.mjs');
  await writeFile(scriptPath, contents, 'utf8');
  return { directory, scriptPath };
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('Echogarden acoustic aligner', () => {
  it('maps repeated words by UTF-16 source offsets and excludes segment speaker headers', async () => {
    const document = makeDocument(['Warren / Canada\n\nGo go, café.', 'Mia / France\n\nGo again.']);
    const fixture = await fixtureScript();
    const aligner = createEchogardenAligner({
      dataDir: join(fixture.directory, 'data'),
      scriptPath: fixture.scriptPath,
    });

    const result = await aligner.align({
      document,
      audioPath: '/tmp/normalized.wav',
      audio: { mediaId: 'fixture-media', durationMs: 20_000, originalOffsetMs: 10_000 },
    });

    const firstGo = document.text.indexOf('Go');
    const secondGo = document.text.indexOf('go,', firstGo + 1);
    const finalGo = document.text.lastIndexOf('Go');
    expect(result).toMatchObject({
      method: 'acoustic_forced_alignment',
      status: 'needs_review',
      provider: 'echogarden-3.4.0-dtw',
      confidenceBasis: 'none',
      sourceWordCount: 5,
      matchedWordCount: 5,
    });
    expect(result.words.map((word) => word.text)).toEqual(['Go', 'go', 'café', 'Go', 'again']);
    expect(result.words.map((word) => word.sourceStartOffset)).toEqual([
      firstGo,
      secondGo,
      document.text.indexOf('café'),
      finalGo,
      document.text.indexOf('again'),
    ]);
    expect(result.words.every((word) => word.status === 'needs_review')).toBe(true);
    expect(result.segments.map((segment) => segment.segmentId)).toEqual(
      document.segments.map((segment) => segment.id),
    );
    expect(result.segments.map((segment) => segment.timeStartMs)).toEqual([10_500, 12_000]);
    expect(result.segments.map((segment) => segment.timeEndMs)).toEqual([11_800, 12_800]);
  });

  it('does not invent positive duration for zero-duration word timestamps', async () => {
    const document = makeDocument(['Warren / Canada\n\nWait now.']);
    const fixture = await fixtureScript();
    const aligner = createEchogardenAligner({
      dataDir: join(fixture.directory, 'data'),
      scriptPath: fixture.scriptPath,
    });

    const result = await aligner.align({
      document,
      audioPath: '/tmp/normalized.wav',
      audio: { durationMs: 5_000 },
    });

    expect(result.words[0]).toMatchObject({
      text: 'Wait',
      timeStartMs: null,
      timeEndMs: null,
      status: 'unmatched',
      evidence: ['echogarden_word_has_no_valid_positive_duration'],
    });
    expect(result.unmatchedText).toEqual([
      expect.objectContaining({ text: 'Wait', startOffset: document.text.indexOf('Wait') }),
    ]);
    expect(result.segments[0]).toMatchObject({
      status: 'needs_review',
      timeStartMs: 500,
      timeEndMs: 1_300,
    });
  });

  it('reports only Echogarden stages and durations emitted by the pinned aligner', async () => {
    const document = makeDocument(['Go now.']);
    const fixture = await fixtureScript(
      ALIGNING_SCRIPT.replace(
        'process.stdout.write(JSON.stringify({',
        "process.stderr.write('Resample audio.. 35.5ms\\nMFCC alignment.. 61ms\\n');\nprocess.stdout.write(JSON.stringify({",
      ),
    );
    const aligner = createEchogardenAligner({
      dataDir: join(fixture.directory, 'data'),
      scriptPath: fixture.scriptPath,
    });
    const reported: Array<{ label: string; status: string; durationMs?: number }> = [];

    await aligner.align({
      document,
      audioPath: '/tmp/normalized.wav',
      audio: { durationMs: 5_000 },
      onProgress: (progress) => reported.push(progress),
    });

    expect(reported).toEqual([
      { label: 'Resample audio', status: 'running' },
      { label: 'Resample audio', status: 'completed', durationMs: 35.5 },
      { label: 'MFCC alignment', status: 'running' },
      { label: 'MFCC alignment', status: 'completed', durationMs: 61 },
    ]);
  });

  it('cancels its child process when the caller aborts', async () => {
    const fixture = await fixtureScript('setInterval(() => {}, 1000);');
    const aligner = createEchogardenAligner({
      dataDir: join(fixture.directory, 'data'),
      scriptPath: fixture.scriptPath,
    });
    const controller = new AbortController();
    const pending = aligner.align({
      document: makeDocument(['Go now.']),
      audioPath: '/tmp/normalized.wav',
      audio: { durationMs: 5_000 },
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 50);

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('terminates a child that exceeds the configured timeout', async () => {
    const fixture = await fixtureScript('setInterval(() => {}, 1000);');
    const aligner = createEchogardenAligner({
      dataDir: join(fixture.directory, 'data'),
      scriptPath: fixture.scriptPath,
      timeoutMs: 50,
    });

    await expect(
      aligner.align({
        document: makeDocument(['Go now.']),
        audioPath: '/tmp/normalized.wav',
        audio: { durationMs: 5_000 },
      }),
    ).rejects.toThrow('timed out after 50ms');
  });
});
