import { describe, it, expect } from 'vitest';
import fixtures from './fixtures/material-contracts.json';
import {
  createDefaultTextParser,
  createDefaultAudioTextAligner,
  type TextDocumentFormat,
} from '@listening/materials';
describe('language-neutral material contracts v1', () => {
  const parser = createDefaultTextParser();
  for (const sample of fixtures.parsing)
    it(sample.id, async () => {
      const document = await parser.parse({
        format: sample.format as TextDocumentFormat,
        content: sample.content,
      });
      expect(document.schemaVersion).toBe(1);
      expect(document.text).toBe(sample.expectedText);
      expect(document.segments[0]?.timeStartMs).toBe(sample.firstStartMs);
      expect(document.segments[0]?.timeEndMs).toBe(sample.firstEndMs);
      for (const segment of document.segments)
        expect(document.text.slice(segment.startOffset, segment.endOffset)).toBe(segment.text);
    });
  for (const sample of fixtures.alignment)
    it(sample.id, async () => {
      const document = await parser.parse({ format: 'text', content: sample.text });
      const result = await createDefaultAudioTextAligner().align({
        document,
        audio: { durationMs: 2000 },
        timedTranscript: { words: sample.words },
      });
      expect(result.status).toBe(sample.status);
      expect(result.segments[0]?.timeStartMs).toBe(sample.firstStartMs);
      expect(result.segments[0]?.timeEndMs).toBe(sample.firstEndMs);
    });
});
