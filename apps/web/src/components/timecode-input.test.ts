// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TimecodeInput } from './timecode-input';

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function render(resetToken = 0, onValidityChange = vi.fn()) {
  await act(async () => {
    root.render(
      createElement(TimecodeInput, {
        valueMs: 3000,
        label: '本句开始时间',
        onChange: vi.fn(),
        onValidityChange,
        resetToken,
      }),
    );
  });
}

async function enterInvalidTimeAndBlur() {
  const input = container.querySelector('input')!;
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    input.focus();
    valueSetter.call(input, 'not a time');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => input.blur());
}

it('keeps the invalid time error when the parent supplies a new validity callback', async () => {
  await render();
  await enterInvalidTimeAndBlur();
  expect(container.querySelector('[role="alert"]')).not.toBeNull();

  await render(0, vi.fn());

  expect(container.querySelector('input')?.getAttribute('aria-invalid')).toBe('true');
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('请输入有效时间码');
});

it('clears an invalid draft when the saved value is reset with a new token', async () => {
  await render();
  await enterInvalidTimeAndBlur();
  expect(container.querySelector('[role="alert"]')).not.toBeNull();

  await render(1);

  expect(container.querySelector('input')?.value).toBe('0:03.000');
  expect(container.querySelector('input')?.getAttribute('aria-invalid')).toBe('false');
  expect(container.querySelector('[role="alert"]')).toBeNull();
});
