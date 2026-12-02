import { translate } from '../i18n/messages';

export function installStudioTooltips() {
  let target: HTMLElement | null = null;
  let tooltip: HTMLElement | undefined;
  let timeout: number | undefined;
  let nextId = 0;
  let pendingValidation = false;

  function dismiss() {
    window.clearTimeout(timeout);
    if (tooltip && target) {
      const ids = target.getAttribute('aria-describedby')?.split(/\s+/) ?? [];
      const remaining = ids.filter((id) => id !== tooltip?.id);
      if (remaining.length) target.setAttribute('aria-describedby', remaining.join(' '));
      else target.removeAttribute('aria-describedby');
      tooltip.remove();
    }
    tooltip = undefined;
    target = null;
  }

  function show(message = target?.dataset.tooltip?.trim(), validation = false) {
    if (!target?.isConnected || !message) return;
    tooltip = document.createElement('div');
    tooltip.id = `studio-tooltip-${++nextId}`;
    tooltip.className = 'studio-tooltip';
    tooltip.setAttribute('role', validation ? 'alert' : 'tooltip');
    tooltip.textContent = message;
    if (typeof tooltip.showPopover === 'function') tooltip.setAttribute('popover', 'manual');
    (target.closest('dialog[open]') ?? document.body).append(tooltip);
    tooltip.showPopover?.();

    const rect = target.getBoundingClientRect();
    const margin = 8;
    const gap = 6;
    const left = Math.min(
      Math.max(margin, rect.left + rect.width / 2 - tooltip.offsetWidth / 2),
      innerWidth - tooltip.offsetWidth - margin,
    );
    const top =
      rect.top >= tooltip.offsetHeight + margin + gap
        ? rect.top - tooltip.offsetHeight - gap
        : rect.bottom + gap;
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
    if (message !== target.getAttribute('aria-label')) {
      const description = target.getAttribute('aria-describedby');
      target.setAttribute(
        'aria-describedby',
        description ? description + ' ' + tooltip.id : tooltip.id,
      );
    }
  }

  function trace(owner: EventTarget | null, immediate = false) {
    if (!(owner instanceof Element)) return;
    const next = owner.closest<HTMLElement>('[data-tooltip]');
    if (!next || next === target) return;
    dismiss();
    target = next;
    if (immediate) show();
    else timeout = window.setTimeout(show, 480);
  }

  document.addEventListener('pointerover', (event) => {
    if (event.pointerType !== 'touch') trace(event.target);
  });
  document.addEventListener('pointerout', (event) => {
    if (
      target &&
      target.contains(event.target instanceof Node ? event.target : null) &&
      !target.contains(event.relatedTarget instanceof Node ? event.relatedTarget : null)
    ) {
      dismiss();
    }
  });
  document.addEventListener('focusin', (event) => {
    if (event.target instanceof Element && event.target.matches(':focus-visible'))
      trace(event.target, true);
  });
  document.addEventListener('focusout', dismiss);
  document.addEventListener('input', (event) => {
    if (event.target === target && tooltip?.getAttribute('role') === 'alert') dismiss();
  });
  document.addEventListener(
    'invalid',
    (event) => {
      const field = event.target;
      if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
      event.preventDefault();
      if (pendingValidation) return;
      pendingValidation = true;
      queueMicrotask(() => {
        pendingValidation = false;
        if (!field.isConnected || field.validity.valid) return;
        field.focus();
        dismiss();
        target = field;
        show(validationMessage(field), true);
      });
    },
    true,
  );
  document.addEventListener('pointerdown', dismiss, true);
  document.addEventListener('contextmenu', dismiss, true);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') dismiss();
  });
  window.addEventListener('scroll', dismiss, true);
  window.addEventListener('resize', dismiss);
}

function validationMessage(field: HTMLInputElement | HTMLTextAreaElement) {
  const locale = document.documentElement.lang === 'en' ? 'en' : 'zh-CN';
  const { validity } = field;
  if (validity.valueMissing) return translate(locale, '请填写此项。', 'Fill in this field.');
  if (validity.typeMismatch && field.type === 'url')
    return translate(locale, '请输入有效的链接。', 'Enter a valid URL.');
  if (validity.rangeOverflow || validity.rangeUnderflow || validity.stepMismatch)
    return translate(locale, '请输入允许范围内的数值。', 'Enter a value within the allowed range.');
  if (validity.badInput) return translate(locale, '请输入有效的数值。', 'Enter a valid number.');
  return translate(locale, '请按此项要求填写。', 'Use the format required for this field.');
}
