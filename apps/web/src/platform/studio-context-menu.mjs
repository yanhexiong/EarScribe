const paths = {
  cut: '<circle cx="6" cy="6" r="3"/><path d="M8.12 8.12 12 12m8-8L8.12 15.88M14.8 14.8 20 20"/><circle cx="6" cy="18" r="3"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  paste:
    '<rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2m0 8h8m-8 4h5"/>',
  all: '<path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3m13 5h3a2 2 0 0 0 2-2v-3"/><rect x="7" y="7" width="10" height="10" rx="1"/>',
};

const labels = {
  cut: ['剪切', 'Cut', 'X'],
  copy: ['复制', 'Copy', 'C'],
  paste: ['粘贴', 'Paste', 'V'],
  all: ['全选', 'Select all', 'A'],
};
const editableInputTypes = new Set(['text', 'password', 'search', 'url', 'tel', 'email', 'number']);

function textControl(target) {
  const owner = target.closest('input, textarea, [contenteditable]');
  if (owner instanceof HTMLInputElement && !editableInputTypes.has(owner.type)) return null;
  if (!owner || owner.matches(':disabled, [contenteditable="false"]')) return null;
  if (owner.hasAttribute('contenteditable') && !owner.isContentEditable) return null;
  return owner;
}

function selectedTextAt(target, point) {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.toString()) return null;
  const range = selection.getRangeAt(0);
  if (!point) return range.intersectsNode(target) ? range.cloneRange() : null;
  return Array.from(range.getClientRects()).some(
    (rect) =>
      point.x >= rect.left &&
      point.x <= rect.right &&
      point.y >= rect.top &&
      point.y <= rect.bottom,
  )
    ? range.cloneRange()
    : null;
}

function selectionFor(control, range) {
  if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) {
    const start = control.selectionStart;
    const end = control.selectionEnd;
    const direction = control.selectionDirection;
    const original = control.value;
    return {
      text:
        start !== null && end !== null && control.type !== 'password'
          ? original.slice(start, end)
          : '',
      restore() {
        control.focus({ preventScroll: true });
        if (start !== null && end !== null)
          control.setSelectionRange(start, end, direction ?? 'none');
      },
      unchanged() {
        return (
          document.activeElement === control &&
          control.selectionStart === start &&
          control.selectionEnd === end &&
          control.value === original
        );
      },
    };
  }
  return {
    text: range?.toString() ?? '',
    restore() {
      control?.focus({ preventScroll: true });
      if (!range?.startContainer.isConnected || !range.endContainer.isConnected) return;
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    },
    unchanged() {
      if (document.activeElement !== control) return false;
      const selection = window.getSelection();
      if (!selection?.rangeCount) return !range;
      const current = selection.getRangeAt(0);
      if (!range) return current.collapsed;
      return (
        current.startContainer === range.startContainer &&
        current.startOffset === range.startOffset &&
        current.endContainer === range.endContainer &&
        current.endOffset === range.endOffset
      );
    },
  };
}

function selectAll(control, target) {
  if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) {
    control.select();
    return;
  }
  const scope = control ?? target.closest('main, dialog, article') ?? document.body;
  window.getSelection()?.selectAllChildren(scope);
}

async function copyText(selection) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(selection.text);
      return true;
    } catch {
      // Some embedded browsers allow the editing command only.
    }
  }
  selection.restore();
  return document.execCommand('copy');
}

function icon(key) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = paths[key];
  return svg;
}

function menuItem(key, english, enabled, action) {
  const [zh, en, shortcut] = labels[key];
  const button = document.createElement('button');
  button.type = 'button';
  button.setAttribute('role', 'menuitem');
  button.setAttribute('aria-keyshortcuts', `Control+${shortcut}`);
  button.dataset.shortcut = shortcut.toLowerCase();
  button.tabIndex = -1;
  button.disabled = !enabled;
  const label = document.createElement('span');
  label.textContent = english ? en : zh;
  const hint = document.createElement('kbd');
  hint.textContent = `Ctrl+${shortcut}`;
  hint.setAttribute('aria-hidden', 'true');
  button.append(icon(key), label, hint);
  button.addEventListener('click', action);
  return button;
}

function placeMenu(menu, { x, y }) {
  const margin = 8;
  const view = window.visualViewport;
  const left = view?.offsetLeft ?? 0;
  const top = view?.offsetTop ?? 0;
  const right = left + (view?.width ?? innerWidth);
  const bottom = top + (view?.height ?? innerHeight);
  menu.style.left = `${Math.max(left + margin, Math.min(x, right - margin - menu.offsetWidth))}px`;
  menu.style.top = `${Math.max(top + margin, Math.min(y, bottom - margin - menu.offsetHeight))}px`;
}

export function installStudioContextMenu() {
  let active;
  let readPermission;
  navigator.permissions
    ?.query({ name: 'clipboard-read' })
    .then((permission) => {
      readPermission = permission;
    })
    .catch(() => undefined);

  function close(restoreFocus = true) {
    if (!active) return;
    const { menu, focus } = active;
    active = undefined;
    menu.remove();
    if (restoreFocus && focus instanceof HTMLElement && focus.isConnected)
      focus.focus({ preventScroll: true });
  }

  function open(target, point) {
    close(false);
    if (!(target instanceof Element)) return;
    const control = textControl(target);
    const range = control?.isContentEditable
      ? selectedTextAt(control, null)
      : selectedTextAt(target, point);
    if (!control && !range) return;

    const canEdit = Boolean(control && !control.readOnly);
    const selection = selectionFor(control, range);
    const invoke = window.__TAURI__?.core?.invoke;
    const canPaste =
      canEdit &&
      Boolean(invoke || (readPermission?.state === 'granted' && navigator.clipboard?.readText));
    const english = document.documentElement.lang === 'en';
    const menu = document.createElement('div');
    menu.className = 'studio-context-menu';
    menu.dataset.noDrag = '';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', english ? 'Context menu' : '右键菜单');
    const add = (key, enabled, action) => {
      menu.append(
        menuItem(key, english, enabled, () => {
          close(false);
          selection.restore();
          void action();
        }),
      );
    };
    if (canEdit) {
      add('cut', Boolean(selection.text), async () => {
        if ((await copyText(selection)) && selection.unchanged()) document.execCommand('delete');
      });
    }
    add('copy', Boolean(selection.text), () => copyText(selection));
    if (canEdit) {
      add('paste', canPaste, async () => {
        try {
          const text = invoke
            ? await invoke('read_studio_clipboard')
            : await navigator.clipboard.readText();
          if (text && selection.unchanged()) document.execCommand('insertText', false, text);
        } catch {
          // The clipboard can be locked by another application.
        }
      });
    }
    const divider = document.createElement('div');
    divider.setAttribute('role', 'separator');
    menu.append(divider);
    add('all', true, () => selectAll(control, target));

    if (typeof menu.showPopover === 'function') menu.setAttribute('popover', 'manual');
    (target.closest('dialog[open]') ?? document.body).append(menu);
    menu.showPopover?.();
    const rect = target.getBoundingClientRect();
    placeMenu(menu, point ?? { x: rect.left, y: rect.bottom });
    const items = Array.from(menu.querySelectorAll('button:enabled'));
    const focus = control ?? document.activeElement;
    active = { menu, focus };
    let index = 0;
    function focusItem(next) {
      items[index].tabIndex = -1;
      index = next;
      items[index].tabIndex = 0;
      items[index].focus({ preventScroll: true });
    }
    focusItem(0);
    menu.addEventListener('keydown', (event) => {
      if (event.key === 'Tab' || event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      if (event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
        const action = items.find((item) => item.dataset.shortcut === event.key.toLowerCase());
        if (action) {
          event.preventDefault();
          event.stopPropagation();
          action.click();
        }
        return;
      }
      const next = {
        ArrowDown: (index + 1) % items.length,
        ArrowUp: (index - 1 + items.length) % items.length,
        Home: 0,
        End: items.length - 1,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      focusItem(next);
    });
  }

  document.addEventListener(
    'contextmenu',
    (event) => {
      event.preventDefault();
      if (active?.menu.contains(event.target)) return;
      const { clientX: x, clientY: y } = event;
      open(event.target, x || y ? { x, y } : null);
    },
    true,
  );
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      event.preventDefault();
      if (!active?.menu.contains(event.target)) open(event.target, null);
    },
    true,
  );
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!active?.menu.contains(event.target)) close(false);
    },
    true,
  );
  window.addEventListener(
    'scroll',
    (event) => {
      if (!active?.menu.contains(event.target instanceof Node ? event.target : null)) close();
    },
    true,
  );
  window.addEventListener('resize', () => close());
  window.addEventListener('blur', () => close(false));
}
