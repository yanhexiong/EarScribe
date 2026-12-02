import { expect, it } from 'vitest';
import { createDefaultTextParser } from '@listening/materials';
import { toSegments } from './document-store.js';

it('retains the subtitle filename as provenance before the shared bilingual splitter runs', async () => {
  const document = await createDefaultTextParser().parse({
    filename: 'lesson.zh-en.srt',
    content: '1\n00:00:00,000 --> 00:00:01,000\nYeah.\n对。\n',
    format: 'auto',
  });
  expect(toSegments(document)[0]?.translationOrigin).toEqual({
    kind: 'subtitle_file',
    fileName: 'lesson.zh-en.srt',
  });
  const plain = await createDefaultTextParser().parse({ content: 'Hello.', format: 'text' });
  expect(toSegments(plain)[0]?.translationOrigin).toBeUndefined();
});
