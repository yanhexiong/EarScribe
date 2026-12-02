import { describe, expect, it } from 'vitest';
import {
  actionAllowsShortcut,
  decodeShortcutOverrides,
  effectiveShortcuts,
  findShortcutConflicts,
  parseShortcut,
  serializeShortcut,
  shortcutActions,
} from './shortcuts.js';

describe('keyboard shortcut settings', () => {
  it('round-trips key codes with canonical modifier order', () => {
    expect(serializeShortcut(parseShortcut('Shift+Alt+KeyP')!)).toBe('Alt+Shift+KeyP');
    expect(parseShortcut('Ctrl+Ctrl+KeyP')).toBeNull();
    expect(parseShortcut('Alt+P')).toBeNull();
    expect(parseShortcut('Escape')).toBeNull();
  });

  it('uses canonical, valid bindings for defaults', () => {
    for (const action of shortcutActions) {
      for (const binding of effectiveShortcuts(action, {})) {
        expect(actionAllowsShortcut(action, binding), action).toBe(true);
        expect(serializeShortcut(parseShortcut(binding)!), action).toBe(binding);
      }
    }
  });

  it('preserves defaults and supports one replacement or an explicit unbind', () => {
    expect(effectiveShortcuts('transcript.next', {})).toEqual([
      'ArrowDown',
      'Ctrl+ArrowDown',
      'Meta+ArrowDown',
    ]);
    expect(effectiveShortcuts('transcript.next', { 'transcript.next': 'Alt+KeyN' })).toEqual([
      'Alt+KeyN',
    ]);
    expect(effectiveShortcuts('transcript.next', { 'transcript.next': null })).toEqual([]);
  });

  it('includes default aliases in overlap checks and permits reuse across different pages', () => {
    expect(findShortcutConflicts('transcript.next', ['Ctrl+ArrowUp'], {})).toEqual([
      'transcript.prev',
    ]);
    expect(findShortcutConflicts('global.jobs', ['Alt+KeyP'], {})).toEqual([
      'dictation.playToggle',
      'review.playToggle',
    ]);
    expect(findShortcutConflicts('transcript.playToggle', ['Space'], {})).toEqual([]);
    expect(findShortcutConflicts('dictation.playToggle', ['Alt+ArrowUp'], {})).toEqual([]);
  });

  it('rejects invalid or overlapping stored bindings and accepts a replacement after unbinding', () => {
    expect(decodeShortcutOverrides({})).toEqual({});
    expect(decodeShortcutOverrides({ unknown: 'KeyP' })).toBeNull();
    expect(decodeShortcutOverrides({ 'global.jobs': 'KeyP' })).toBeNull();
    expect(decodeShortcutOverrides({ 'global.jobs': 'Alt+KeyP' })).toBeNull();
    expect(decodeShortcutOverrides({ 'transcript.next': 'Ctrl+ArrowUp' })).toBeNull();
    expect(
      decodeShortcutOverrides({
        'transcript.next': 'Ctrl+ArrowUp',
        'transcript.prev': null,
        'dictation.playToggle': 'Shift+Alt+KeyP',
      }),
    ).toEqual({
      'transcript.next': 'Ctrl+ArrowUp',
      'transcript.prev': null,
      'dictation.playToggle': 'Alt+Shift+KeyP',
    });
  });

  it('allows Tab only for navigation among dictation blanks', () => {
    expect(actionAllowsShortcut('global.jobs', 'Tab')).toBe(false);
    expect(actionAllowsShortcut('transcript.playToggle', 'Tab')).toBe(false);
    expect(actionAllowsShortcut('dictation.nextBlank', 'Tab')).toBe(true);
    expect(actionAllowsShortcut('dictation.prevBlank', 'Shift+Tab')).toBe(true);
    expect(actionAllowsShortcut('dictation.nextBlank', 'Ctrl+Tab')).toBe(false);
    expect(actionAllowsShortcut('dictation.submit', 'Tab')).toBe(false);
  });
});
