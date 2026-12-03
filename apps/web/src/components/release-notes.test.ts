import { it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReleaseNotes } from './release-notes';
it('renders release notes from an allowlist of React elements', () => {
  const html = renderToStaticMarkup(
    createElement(ReleaseNotes, {
      markdown:
        '## News\n\n- **Bold** and *italic*\n- `code` [safe](https://github.com) [blocked](javascript:bad)\n\n![tracker](https://example.org/a.png)\n\n<script>unsafe()</script>\n\n<img src=x onerror=bad>',
    }),
  );
  expect(html).toContain('<strong>Bold</strong>');
  expect(html).toContain('href="https://github.com/"');
  expect(html).not.toMatch(/<script|<img|javascript:|onerror|unsafe\(\)/);
});
