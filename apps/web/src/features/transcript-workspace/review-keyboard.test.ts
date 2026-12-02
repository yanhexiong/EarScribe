// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { matchReviewShortcut } from './review-keyboard';

function classify(
  overrides: KeyboardEventInit,
  targetType: 'div' | 'input' | 'button' = 'div',
  hasSelection = false,
) {
  const target = document.body.appendChild(document.createElement(targetType));
  const event = new KeyboardEvent('keydown', overrides);
  target.dispatchEvent(event);
  return matchReviewShortcut(event, {}, hasSelection);
}

afterEach(() => document.body.replaceChildren());

describe('review keyboard shortcuts', () => {
  it.each([
    [{ code: 'KeyF', ctrlKey: true }, 'transcript.search'],
    [{ code: 'ArrowUp', metaKey: true }, 'transcript.prev'],
    [{ code: 'ArrowDown', ctrlKey: true }, 'transcript.next'],
    [{ code: 'KeyZ', ctrlKey: true }, 'transcript.undo'],
    [{ code: 'KeyZ', metaKey: true, shiftKey: true }, 'transcript.redo'],
    [{ code: 'KeyY', ctrlKey: true }, 'transcript.redo'],
    [{ code: 'KeyS', ctrlKey: true }, 'transcript.save'],
  ] as const)('matches modified shortcut %o', (input, expected) => {
    expect(classify(input)).toBe(expected);
  });

  it.each([
    [{ code: 'BracketLeft' }, 'transcript.markStart'],
    [{ code: 'BracketRight' }, 'transcript.markEnd'],
    [{ key: '?' }, 'transcript.help'],
    [{ code: 'KeyR' }, 'transcript.replay'],
    [{ code: 'KeyL' }, 'transcript.loop'],
    [{ code: 'KeyS' }, 'transcript.split'],
    [{ code: 'KeyM' }, 'transcript.merge'],
    [{ code: 'Delete' }, 'transcript.delete'],
    [{ code: 'Backspace' }, 'transcript.delete'],
    [{ code: 'ArrowUp' }, 'transcript.prev'],
    [{ code: 'ArrowDown' }, 'transcript.next'],
    [{ code: 'Enter' }, 'transcript.confirm'],
    [{ code: 'Space' }, 'transcript.playToggle'],
  ] as const)('matches workspace shortcut %o', (input, expected) => {
    expect(classify(input)).toBe(expected);
  });

  it('keeps native editing and control keyboard affordances', () => {
    expect(classify({ code: 'KeyZ', ctrlKey: true }, 'input')).toBeNull();
    expect(classify({ code: 'ArrowDown' }, 'input')).toBeNull();
    expect(classify({ code: 'KeyR' }, 'input')).toBeNull();
    expect(classify({ code: 'Backspace' }, 'input')).toBeNull();
    expect(classify({ code: 'Delete' }, 'input')).toBeNull();
    expect(classify({ code: 'Enter' }, 'button')).toBeNull();
    expect(classify({ code: 'Space' }, 'button')).toBeNull();
  });

  it('retains Escape when proofreading has selected rows', () => {
    expect(classify({ key: 'Escape' })).toBeNull();
    expect(classify({ key: 'Escape' }, 'div', true)).toBe('clear-selection');
    expect(classify({ key: 'Escape' }, 'input', true)).toBeNull();
  });

  it('ignores repeated and unmatched modified keys', () => {
    expect(classify({ code: 'KeyR', repeat: true })).toBeNull();
    expect(classify({ code: 'KeyF', ctrlKey: true, altKey: true })).toBeNull();
    expect(classify({ code: 'KeyR', metaKey: true })).toBeNull();
  });
});
