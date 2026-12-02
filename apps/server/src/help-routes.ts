import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { marked } from 'marked';
import { projectRoot } from '@listening/runtime';

const guidePath = (english: boolean) =>
  join(projectRoot(), 'docs', english ? 'API_INTEGRATION_GUIDE.en.md' : 'API_INTEGRATION_GUIDE.md');
type GuideQuery = { Querystring: { locale?: string } };

/** Render only our checked-in guide, never a request-supplied file or Markdown string. */
export function registerHelpRoutes(server: FastifyInstance): void {
  server.get<GuideQuery>('/api/v1/help/providers.md', async (request, reply) => {
    const english = request.query.locale === 'en';
    return reply
      .type('text/markdown; charset=utf-8')
      .header(
        'Content-Disposition',
        `attachment; filename=API_INTEGRATION_GUIDE${english ? '.en' : ''}.md`,
      )
      .send(await readFile(guidePath(english), 'utf8'));
  });
  server.get<GuideQuery>('/api/v1/help/providers', async (request, reply) => {
    const english = request.query.locale === 'en';
    const markdown = await readFile(guidePath(english), 'utf8');
    const links: string[] = [];
    const body = marked
      .parse(markdown, { async: false })
      .replace(/<h2>(.*?)<\/h2>/g, (_match, label: string) => {
        const id = `section-${links.length + 1}`;
        links.push(`<li><a href="#${id}">${label}</a></li>`);
        return `<h2 id="${id}" tabindex="-1">${label}</h2>`;
      });
    return reply.type('text/html; charset=utf-8').send(`<!doctype html>
<html lang="${english ? 'en' : 'zh-CN'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${english ? 'Model provider guide · EarScribe' : 'API 接入教程 · 听写间'}</title>
<style>
  :root {
    --font-sans: 'Segoe UI Variable Text', 'Segoe UI', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif;
    --font-mono: 'Cascadia Mono', 'Cascadia Code', ui-monospace, SFMono-Regular, Menlo, Consolas, 'PingFang SC', 'Microsoft YaHei', monospace;
    color-scheme: light dark;
    font-family: var(--font-sans);
    line-height: 1.75;
  }
  button, input, textarea, select, optgroup, option, dialog { font-family: inherit; }
  code, pre, kbd, samp { font-family: var(--font-mono); }
  body { margin: 0; background: Canvas; color: CanvasText; }
  main { max-width: 72rem; margin: auto; padding: 1.5rem clamp(1rem, 4vw, 3rem) 4rem; }
  a { color: LinkText; text-underline-offset: .2em; overflow-wrap: anywhere; }
  a:focus-visible { outline: 2px solid currentColor; outline-offset: 4px; }
  nav { border: 1px solid GrayText; border-radius: .5rem; padding: 1rem; margin: 1.5rem 0; }
  nav ol { margin: .5rem 0 0; padding-left: 0; list-style: none; columns: 2 20rem; }
  nav li { break-inside: avoid; padding: .2rem 0; }
  h1 { font-size: clamp(1.7rem, 5vw, 2.4rem); }
  h2 { margin-top: 2.5rem; scroll-margin-top: 1rem; font-size: 1.4rem; }
  p, li, td { overflow-wrap: anywhere; }
  table { display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; font-size: .94rem; }
  th, td { min-width: 8rem; border: 1px solid GrayText; padding: .6rem .8rem; text-align: left; vertical-align: top; }
  pre { padding: 1rem; border: 1px solid GrayText; border-radius: .4rem; overflow-x: auto; }
  code { font-size: .9em; }
  .skip { display: inline-block; margin-bottom: .5rem; }
  @media print { nav, .skip { display: none; } main { max-width: none; padding: 0; } pre { white-space: pre-wrap; } table { display: table; width: 100%; } th, td { min-width: 0; } }
</style>
</head>
<body><main>
<a class="skip" href="#guide-content">${english ? 'Skip to guide' : '跳到教程正文'}</a>
<a href="${english ? '/api/v1/help/providers' : '/api/v1/help/providers?locale=en'}" hreflang="${english ? 'zh-CN' : 'en'}">${english ? 'Simplified Chinese' : 'English'}</a>
<article id="guide-content">${body.replace('<h2 ', `<nav aria-label="${english ? 'Guide contents' : '教程目录'}"><strong>${english ? 'Choose a topic' : '选择你要接入的功能'}</strong><ol>${links.join('')}</ol></nav><h2 `)}</article>
</main></body></html>`);
  });
}
