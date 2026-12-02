import { describe, expect, it } from 'vitest';
import { parseArticle } from './article-parser.js';

describe('parseArticle', () => {
  it('uses declared selectors, keeps paragraph boundaries, and strips active HTML', async () => {
    const result = await parseArticle({
      url: 'https://example.test/lesson',
      html: `<!doctype html><title>Page title</title>
        <nav>Navigation</nav>
        <main id="lesson"><h1>Lesson title</h1><p>First sentence.</p>
          <div class="advert">Not part of the lesson</div>
          <p onclick="alert(1)"><a href="javascript:alert(1)">Second sentence.</a></p>
          <script>throw new Error('must not run')</script>
        </main>`,
      rule: {
        id: 'lesson-test',
        contentSelector: '#lesson',
        titleSelector: 'h1',
        excludeSelectors: ['.advert'],
      },
    });

    expect(result.parser).toBe('selector-rule');
    expect(result.ruleId).toBe('lesson-test');
    expect(result.title).toBe('Lesson title');
    expect(result.text).toBe('Lesson title\n\nFirst sentence.\n\nSecond sentence.');
    expect(result.safeHtml).not.toMatch(/onclick|javascript:|<script/iu);
    expect(result.text).not.toContain('Not part');
  });

  it('uses Readability when no selector rule matches, without executing page scripts', async () => {
    const result = await parseArticle({
      url: 'https://example.test/articles/story',
      html: `<!doctype html><html><head><title>Story title</title></head><body>
        <nav>Top navigation and unrelated links</nav>
        <article><h1>Useful story</h1>
          <p>${'A readable paragraph about careful listening and ordinary life. '.repeat(8)}</p>
          <p>${'A second paragraph gives enough detail for a reader view extraction. '.repeat(8)}</p>
          <script>document.body.dataset.executed = 'yes'</script>
        </article>
        <footer>Footer controls</footer>
      </body></html>`,
    });

    expect(result.parser).toBe('readability');
    expect(result.ruleId).toBeNull();
    expect(result.title).toBe('Story title');
    expect(result.text).toContain('Useful story');
    expect(result.text).not.toContain('Top navigation');
    expect(result.text).not.toContain('Footer controls');
    expect(result.safeHtml).not.toContain('<script');
  });

  it('extracts only explicitly selected primary audio candidates and excludes examples', async () => {
    const result = await parseArticle({
      url: 'https://example.test/lesson',
      html: `<main><article><p>Lesson text.</p>
        <audio src="/media/main.mp3"></audio>
        <aside class="vocabulary"><audio src="/media/vocabulary-example.mp3"></audio></aside>
        <a href="https://cdn.example.test/word-example.mp3">Example</a>
      </article></main>`,
      rule: {
        id: 'audio-test',
        contentSelector: 'article',
        excludeSelectors: ['.vocabulary'],
        audioSelector: 'audio[src], a[href]',
        audioAttribute: 'src',
      },
    });

    expect(result.audioUrls).toEqual(['https://example.test/media/main.mp3']);
  });

  it('warns and falls back when a selector is invalid or empty', async () => {
    const result = await parseArticle({
      url: 'https://example.test/story',
      html: `<article><h1>Useful story</h1><p>${'A readable article paragraph. '.repeat(20)}</p></article>`,
      rule: {
        id: 'missing',
        contentSelector: '.does-not-exist',
        excludeSelectors: [],
      },
    });

    expect(result.parser).toBe('readability');
    expect(result.warnings[0]).toContain('未找到正文选择器');
    expect(result.text).toContain('Useful story');
  });
});
