import {
  effectiveShortcuts,
  parseShortcut,
  serializeShortcut,
  shortcutCatalog,
  type ShortcutAction,
  type ShortcutOverrides,
} from '@listening/contracts';

export interface ShortcutKey {
  code: string;
  key?: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

export function shortcutFromKey(event: ShortcutKey): string | null {
  if (event.key === '?' && !event.ctrlKey && !event.altKey && !event.metaKey) return 'Shift+Slash';
  const candidate = [
    event.ctrlKey && 'Ctrl',
    event.altKey && 'Alt',
    event.shiftKey && 'Shift',
    event.metaKey && 'Meta',
    event.code,
  ]
    .filter(Boolean)
    .join('+');
  const parsed = parseShortcut(candidate);
  return parsed ? serializeShortcut(parsed) : null;
}

const textTargets =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';
const nativeControls = 'button, a, summary, [role="tab"], [role="button"], [role="slider"]';
const isolatedTargets =
  'dialog:not([data-shortcuts-modeless]), [role="menu"], [role="listbox"]:not([data-shortcuts-workspace-list]), [role="combobox"][aria-expanded="true"]';

export function isShortcutEditableTarget(target: EventTarget | null) {
  return target instanceof Element && Boolean(target.closest(textTargets));
}

export function shortcutContextBlocked(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.getModifierState('AltGraph')
  )
    return true;
  const target = event.target instanceof Element ? event.target : null;
  return Boolean(
    target?.closest(isolatedTargets) ||
    document.querySelector('dialog:modal, [data-shortcut-capture]'),
  );
}

export function matchShortcut(
  event: KeyboardEvent,
  overrides: ShortcutOverrides,
  actions: readonly ShortcutAction[],
): ShortcutAction | null {
  if (shortcutContextBlocked(event)) return null;
  const binding = shortcutFromKey(event);
  if (!binding || event.code === 'Tab') return null;
  const target = event.target instanceof Element ? event.target : null;
  const modified = event.altKey || event.ctrlKey || event.metaKey;
  const editing = isShortcutEditableTarget(event.target);
  if (
    editing &&
    (!modified ||
      ['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.code))
  )
    return null;
  if (
    target?.closest(nativeControls) &&
    !modified &&
    ['Space', 'Enter', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.code)
  )
    return null;
  return (
    actions.find((action) => {
      if (
        event.repeat &&
        !['dictation.rewind', 'dictation.forward', 'cloze.prev', 'cloze.next'].includes(action)
      )
        return false;
      if (editing && (action === 'transcript.undo' || action === 'transcript.redo')) return false;
      return effectiveShortcuts(action, overrides).includes(binding);
    }) ?? null
  );
}

const codeLabels: Record<string, string> = {
  BracketLeft: '[',
  BracketRight: ']',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
};

export function shortcutLabel(binding: string) {
  const parsed = parseShortcut(binding);
  if (!parsed) return binding;
  const code = codeLabels[parsed.code] ?? parsed.code.replace(/^(Key|Digit)/, '');
  if (binding === 'Shift+Slash') return '?';
  return [...parsed.modifiers, code].join('+');
}

export function actionShortcuts(action: ShortcutAction, overrides: ShortcutOverrides) {
  return effectiveShortcuts(action, overrides).map(shortcutLabel).join(' / ');
}

export function shortcutName(action: ShortcutAction, t: (zh: string, en: string) => string) {
  const [, zh, en] = shortcutCatalog[action];
  return t(zh, en);
}
