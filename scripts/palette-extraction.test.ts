import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
it('preserves the contiguous palette blocks consumed by the native bootstrap build', () => {
  const css = readFileSync('apps/web/src/styles.css', 'utf8').replaceAll('\r\n', '\n').trimStart();
  const all = css.split('\n}');
  expect(all.shift()).toMatch(/^:root \{/);
  const palettes = all
    .map((s) => s.trimStart())
    .slice(
      0,
      all.findIndex((s) => !/^:root\[(?:data-palette=|data-custom-accent\])/.test(s.trimStart())),
    );
  const ids = palettes.flatMap((b) =>
    [...b.matchAll(/data-palette=["']?([a-z]+)/g)].map((m) => m[1]),
  );
  expect(new Set(ids)).toEqual(
    new Set([
      'slate',
      'sand',
      'indigo',
      'graphite',
      'midnight',
      ...(ids.includes('pine') ? ['pine'] : []),
    ]),
  );
  expect(palettes.some((b) => b.startsWith(':root[data-custom-accent]'))).toBe(true);
});
