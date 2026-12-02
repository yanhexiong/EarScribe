// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { SentenceClipButton } from './sentence-clip-button';

function render(
  audioAvailable: boolean,
  range: { startMs: number; endMs: number } | null,
  playing = false,
) {
  const node = document.createElement('div');
  node.innerHTML = renderToStaticMarkup(
    createElement(SentenceClipButton, {
      audioAvailable,
      range,
      playing,
      sentenceNumber: 2,
      onToggle: () => {},
    }),
  );
  return node;
}

it('shows neither clip controls nor timing tags without material media', () => {
  for (const range of [null, { startMs: 1000, endMs: 2000 }])
    expect(render(false, range).innerHTML).toBe('');
});

it('explains missing timing with a stage-one alignment tag instead of a play button', () => {
  const node = render(true, null);
  expect(node.querySelector('button')).toBeNull();
  const tag = node.querySelector('.sentence-clip-button__untimed');
  expect(tag?.textContent).toBe('没有音频时间');
  expect(tag?.getAttribute('data-tooltip')).toContain('第一阶段');
});

it('changes the icon, words, accessible action and pressed state together', () => {
  const range = { startMs: 1250, endMs: 2700 };
  const idle = render(true, range);
  expect(idle.querySelector('button')?.getAttribute('aria-label')).toBe('播放原文第 2 句的音频');
  expect(idle.querySelector('button')?.getAttribute('aria-pressed')).toBe('false');
  expect(idle.querySelector('button')?.classList.contains('button--outline')).toBe(true);
  expect(idle.textContent).toContain('听本句');
  expect(idle.textContent).toContain('0:01.25–0:02.70');
  expect(idle.querySelector('.lucide-play')).not.toBeNull();
  const active = render(true, range, true);
  expect(active.querySelector('button')?.getAttribute('aria-label')).toBe('停止原文第 2 句的音频');
  expect(active.querySelector('button')?.getAttribute('aria-pressed')).toBe('true');
  expect(active.querySelector('button')?.classList.contains('button--primary')).toBe(true);
  expect(active.textContent).toContain('停止');
  expect(active.querySelector('.lucide-square')).not.toBeNull();
});
