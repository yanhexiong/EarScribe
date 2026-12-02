import type { RouteRegistrar } from './route-adapter.js';
import { beginRequestProcessing, readUpload, requestSignal } from './request-scope.js';
import type { ServerContext } from './server-context.js';
import type { TextDocumentInputFormat } from '@listening/materials';

export function registerDocumentParseRoutes(route: RouteRegistrar, context: ServerContext): void {
  route(
    'POST',
    '/documents/parse',
    async (request) => {
      let input: { content: string | Buffer; filename?: string; format: TextDocumentInputFormat } =
        {
          content: '',
          format: 'text',
        };
      for await (const part of request.parts()) {
        if (part.type === 'file')
          input = {
            content: await readUpload(part.file, requestSignal(request)),
            filename: part.filename,
            format: 'auto',
          };
        else if (part.fieldname === 'text' && input.format !== 'auto')
          input.content = String(part.value);
      }
      beginRequestProcessing(request);
      return context.parser.parse(input);
    },
    { uploadTimeoutMs: 10 * 60_000, processingTimeoutMs: 120_000 },
  );
}
