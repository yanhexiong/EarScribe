// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { matchShortcut, shortcutFromKey } from './shortcuts';

function keyOn(target: HTMLElement, input: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...input,
  });
  target.dispatchEvent(event);
  return event;
}

afterEach(() => document.body.replaceChildren());

describe('shortcut dispatch', () => {
  it('uses physical keys, exact modifiers, and the effective assignment', () => {
    const event = keyOn(document.body, { code: 'KeyP', key: 'π', altKey: true });
    expect(shortcutFromKey(event)).toBe('Alt+KeyP');
    expect(matchShortcut(event, {}, ['dictation.playToggle'])).toBe('dictation.playToggle');
    expect(
      matchShortcut(event, { 'dictation.playToggle': 'Alt+KeyO' }, ['dictation.playToggle']),
    ).toBeNull();
    expect(
      matchShortcut(event, { 'dictation.playToggle': null }, ['dictation.playToggle']),
    ).toBeNull();
    const extra = keyOn(document.body, { code: 'KeyP', altKey: true, shiftKey: true });
    expect(matchShortcut(extra, {}, ['dictation.playToggle'])).toBeNull();
  });

  it('protects editable text and native controls but permits designated modified commands', () => {
    const input = document.body.appendChild(document.createElement('input'));
    const play = keyOn(input, { code: 'KeyP', altKey: true });
    expect(matchShortcut(play, {}, ['dictation.playToggle'])).toBe('dictation.playToggle');
    expect(matchShortcut(play, {}, ['cloze.playToggle'])).toBeNull();
    const split = keyOn(input, { code: 'KeyS' });
    expect(matchShortcut(split, {}, ['transcript.split'])).toBeNull();
    const undo = keyOn(input, { code: 'KeyZ', ctrlKey: true });
    expect(matchShortcut(undo, {}, ['transcript.undo'])).toBeNull();
    const save = keyOn(input, { code: 'KeyS', ctrlKey: true });
    expect(matchShortcut(save, {}, ['transcript.save'])).toBe('transcript.save');
    const button = document.body.appendChild(document.createElement('button'));
    const enter = keyOn(button, { code: 'Enter' });
    expect(matchShortcut(enter, {}, ['transcript.confirm'])).toBeNull();
  });

  it('accepts sentence row shortcuts while guarding popup listboxes and dialogs', () => {
    const dialog = document.body.appendChild(document.createElement('dialog'));
    const list = document.body.appendChild(document.createElement('div'));
    list.setAttribute('role', 'listbox');
    const row = list.appendChild(document.createElement('div'));
    row.setAttribute('role', 'option');
    const actions = ['transcript.confirm', 'transcript.merge'] as const;

    expect(matchShortcut(keyOn(row, { code: 'Enter' }), {}, actions)).toBeNull();
    list.setAttribute('data-shortcuts-workspace-list', '');
    expect(matchShortcut(keyOn(row, { code: 'Enter' }), {}, actions)).toBe('transcript.confirm');
    expect(matchShortcut(keyOn(row, { code: 'KeyM' }), {}, actions)).toBe('transcript.merge');

    const popup = row.appendChild(document.createElement('div'));
    popup.setAttribute('role', 'listbox');
    expect(matchShortcut(keyOn(popup, { code: 'Enter' }), {}, actions)).toBeNull();
    dialog.appendChild(list);
    expect(matchShortcut(keyOn(row, { code: 'KeyM' }), {}, actions)).toBeNull();
  });

  it('suppresses IME, modal, recording, prevents double handling and limits key repeat', () => {
    const actions = ['dictation.playToggle', 'dictation.rewind'] as const;
    for (const options of [{ isComposing: true }, { repeat: true }])
      expect(
        matchShortcut(
          keyOn(document.body, { code: 'KeyP', altKey: true, ...options }),
          {},
          actions,
        ),
      ).toBeNull();
    expect(
      matchShortcut(
        keyOn(document.body, { code: 'KeyJ', altKey: true, repeat: true }),
        {},
        actions,
      ),
    ).toBe('dictation.rewind');

    const dialog = document.body.appendChild(document.createElement('dialog'));
    const event = keyOn(dialog, { code: 'KeyP', altKey: true });
    expect(matchShortcut(event, {}, actions)).toBeNull();
    dialog.setAttribute('data-shortcuts-modeless', '');
    expect(matchShortcut(event, {}, actions)).toBe('dictation.playToggle');
    const recording = document.body.appendChild(document.createElement('div'));
    recording.setAttribute('data-shortcut-capture', '');
    expect(matchShortcut(event, {}, actions)).toBeNull();
    recording.remove();
    event.preventDefault();
    expect(matchShortcut(event, {}, actions)).toBeNull();
  });
});
