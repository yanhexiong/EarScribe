import { describe, expect, it } from 'vitest';
import {
  emptyTranscriptHistory,
  recordTranscriptEdit,
  redoTranscriptEdit,
  undoTranscriptEdit,
} from './review-history';

describe('transcript edit history', () => {
  it('undoes and redoes text and structural edits in order', () => {
    const original = [{ id: 'one', text: 'A sentence.' }];
    const edited = [{ id: 'one', text: 'A corrected sentence.' }];
    const split = [
      { id: 'one', text: 'A corrected' },
      { id: 'two', text: 'sentence.' },
    ];
    const history = recordTranscriptEdit(
      recordTranscriptEdit(emptyTranscriptHistory<{ id: string; text: string }>(), original, 10),
      edited,
      10,
    );

    const undoSplit = undoTranscriptEdit(history, split)!;
    expect(undoSplit.segments).toEqual(edited);
    const undoText = undoTranscriptEdit(undoSplit.history, undoSplit.segments)!;
    expect(undoText.segments).toEqual(original);
    const redoText = redoTranscriptEdit(undoText.history, undoText.segments)!;
    expect(redoText.segments).toEqual(edited);
    const redoSplit = redoTranscriptEdit(redoText.history, redoText.segments)!;
    expect(redoSplit.segments).toEqual(split);
  });

  it('caps retained snapshots and clears redo after a new edit', () => {
    let history = emptyTranscriptHistory<{ id: string; text: string }>();
    let current = [{ id: 'one', text: '0' }];
    for (let index = 1; index <= 4; index += 1) {
      history = recordTranscriptEdit(history, current, 2);
      current = [{ id: 'one', text: String(index) }];
    }
    expect(history.past).toHaveLength(2);
    const undone = undoTranscriptEdit(history, current)!;
    const branched = recordTranscriptEdit(undone.history, undone.segments, 2);
    expect(branched.future).toEqual([]);
  });
});
