import { configuredSourceRegistry, dataDirectory } from '@listening/runtime';
import { safeFetch } from '@listening/sources';
import { createDefaultTextParser } from '@listening/materials';

const [sourceId, url] = process.argv.slice(2).filter((argument) => argument !== '--');
if (!sourceId || !url) throw new Error('用法：pnpm source:inspect <来源 ID> <课程 URL>');
const adapter = configuredSourceRegistry(dataDirectory()).get(sourceId);
if (!adapter) throw new Error('没有配置该来源：' + sourceId);
const imported = await adapter.import(url);
const resource = imported.documentResource;
const document = await safeFetch(resource.url, {
  allowedHosts: imported.allowedDocumentHosts ?? [new URL(resource.url).hostname],
  maxBytes: 50 * 1024 * 1024,
  timeoutMs: 60_000,
});
const parsed = await createDefaultTextParser().parse({
  format: resource.format,
  content: document.bytes,
  filename: resource.filename,
  sourceUrl: resource.url,
  contentSelector: resource.contentSelector,
  contentExcludeSelectors: resource.contentExcludeSelectors,
});
console.log(
  JSON.stringify(
    {
      title: imported.title,
      sourceId,
      ruleRevision: imported.metadata.profileRevision,
      audioKind: imported.audioKind ?? 'direct',
      audioUrl: imported.audioUrl,
      documentResource: resource,
      textLength: parsed.text.length,
      segments: parsed.segments.length,
      warnings: parsed.warnings,
    },
    null,
    2,
  ),
);
