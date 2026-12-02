import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MaterialDetail, Segment } from '@listening/contracts';
import { editableFromSegment } from './revision-segment-inputs';
import {
  clearLocalDraft,
  localDraftRecovery,
  readLocalDraft,
  writeLocalDraft,
  type LocalTranscriptDraft,
} from './transcript-local-draft';

class MemoryStorage {
  items = new Map<string, string>();
  limit = Infinity;
  get length() {
    return this.items.size;
  }
  key(index: number) {
    return [...this.items.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    const used = [...this.items].reduce(
      (sum, [name, text]) => sum + (name === key ? 0 : text.length),
      0,
    );
    if (used + value.length > this.limit) throw new DOMException('full', 'QuotaExceededError');
    this.items.set(key, value);
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
}

let store: MemoryStorage;
beforeEach(() => {
  store = new MemoryStorage();
  vi.stubGlobal('window', { localStorage: store });
});
afterEach(() => vi.unstubAllGlobals());

function segment(id: string, text: string, start: number | null, end: number | null): Segment {
  return {
    id,
    revisionId: 'r1',
    ordinal: 0,
    text,
    textStartOffset: 0,
    textEndOffset: text.length,
    timeStartMs: start,
    timeEndMs: end,
    alignmentStatus: 'manual',
    excludedFromExercises: false,
    createdAt: '2026-11-04T00:00:00.000Z',
  };
}

const saved = [segment('a', 'One.', 0, 1000), segment('b', 'Two.', null, null)];

function detail(version: number, segments = saved): MaterialDetail {
  return {
    material: { id: 'm1', mediaId: 'media', durationMs: 8000 },
    revision: { id: 'r1', version },
    segments,
  } as unknown as MaterialDetail;
}

function draft(overrides: Partial<LocalTranscriptDraft> = {}): LocalTranscriptDraft {
  const rows = saved.map(editableFromSegment);
  rows[1] = { ...rows[1]!, startMs: 1000, endMs: 2400 };
  return {
    materialId: 'm1',
    revisionId: 'r1',
    baseVersion: 3,
    savedAt: Date.now(),
    segments: rows,
    ...overrides,
  };
}

describe('local transcript copy', () => {
  it('round-trips without translation drafts', () => {
    const value = draft();
    value.segments[0] = { ...value.segments[0]!, translationDraft: '一。' };
    expect(writeLocalDraft(value)).toBe(true);
    const read = readLocalDraft('m1')!;
    expect(read.segments[1]).toMatchObject({ startMs: 1000, endMs: 2400 });
    expect(read.segments[0]).not.toHaveProperty('translationDraft');
    clearLocalDraft('m1');
    expect(readLocalDraft('m1')).toBeNull();
  });

  it('drops copies that are old or malformed', () => {
    writeLocalDraft(draft({ savedAt: Date.now() - 31 * 24 * 60 * 60 * 1000 }));
    expect(readLocalDraft('m1')).toBeNull();
    store.setItem('listening.unsaved-transcript.m1', '{"materialId":"m1"}');
    expect(readLocalDraft('m1')).toBeNull();
  });

  it('a full store gives up other materials first', () => {
    writeLocalDraft(draft({ materialId: 'old', savedAt: Date.now() - 1000 }));
    store.limit = JSON.stringify(draft()).length + 200;
    expect(writeLocalDraft(draft())).toBe(true);
    expect(readLocalDraft('old')).toBeNull();
    expect(readLocalDraft('m1')).not.toBeNull();
  });

  it('restores on the same version, asks after a change, discards what was saved', () => {
    expect(localDraftRecovery(draft(), detail(3))).toMatchObject({ kind: 'restore', changed: 1 });
    expect(localDraftRecovery(draft(), detail(4))).toMatchObject({ kind: 'conflict', changed: 1 });
    const savedLater = [saved[0]!, segment('b', 'Two.', 1000, 2400)];
    expect(localDraftRecovery(draft(), detail(4, savedLater))).toEqual({ kind: 'discard' });
    expect(localDraftRecovery(draft({ revisionId: 'other' }), detail(3))).toEqual({
      kind: 'none',
    });
    expect(localDraftRecovery(null, detail(3))).toEqual({ kind: 'none' });
  });
});
