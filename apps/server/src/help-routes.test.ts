import Fastify from 'fastify';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { projectRoot } from '@listening/runtime';
import { expect, it } from 'vitest';
import { registerHelpRoutes } from './help-routes.js';

it('serves the complete checked-in API tutorial as HTML and Markdown without provider configuration', async () => {
  const server = Fastify();
  registerHelpRoutes(server);
  try {
    const source = await readFile(join(projectRoot(), 'docs/API_INTEGRATION_GUIDE.md'), 'utf8');
    const markdown = await server.inject('/api/v1/help/providers.md');
    expect(markdown.statusCode).toBe(200);
    expect(markdown.headers['content-type']).toContain('text/markdown');
    expect(markdown.body).toBe(source);
    const page = await server.inject('/api/v1/help/providers');
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    expect(page.body).toContain('lang="zh-CN"');
    expect(page.body).toContain('name="viewport"');
    expect(page.body).toContain('<title>API 接入教程 · 听写间</title>');
    expect(page.body).toContain('href="/settings#models"');
    expect(page.body).toContain('href="/api/v1/help/providers.md"');
    expect(page.body).toContain('json_schema');
    expect(page.body).toContain('json_object');
    expect(page.body).toContain('audio/transcriptions');
    expect(page.body).toContain('MinerU');
    const anchors = [...page.body.matchAll(/href="#(section-\d+)"/g)].map((m) => m[1]);
    expect(anchors).toHaveLength((source.match(/^## /gm) ?? []).length);
    for (const id of anchors) expect(page.body).toContain(`id="${id}"`);
    expect(page.body).not.toContain('<script');
    const english = await server.inject('/api/v1/help/providers?locale=en');
    expect(english.statusCode).toBe(200);
    expect(english.body).toContain('lang="en"');
    expect(english.body).toContain('<title>Model provider guide · EarScribe</title>');
    expect(english.body).toContain('Quick apply');
    expect(english.body).toContain('hreflang="zh-CN">Simplified Chinese</a>');
    expect(english.body).not.toMatch(/[\p{Script=Han}\u3000-\u303f\uff01-\uff60]/u);
    const englishMarkdown = await server.inject('/api/v1/help/providers.md?locale=en');
    expect(englishMarkdown.headers['content-disposition']).toContain('API_INTEGRATION_GUIDE.en.md');
  } finally {
    await server.close();
  }
});
