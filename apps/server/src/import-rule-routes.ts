import {
  createImportRule,
  deleteImportRule,
  detectImportLink,
  duplicateImportRule,
  enableImportRule,
  IMPORT_CHANNELS,
  importRuleIdSchema,
  importRuleInputSchema,
  listImportRules,
  resetImportRule,
  updateImportRule,
  type Runtime,
} from '@listening/runtime';
import { z } from 'zod';
import type { RouteRegistrar } from './route-adapter.js';
import { markRequestCommitted } from './request-scope.js';

const idParams = z.object({ id: importRuleIdSchema });
const duplicateInput = importRuleInputSchema.pick({ name: true, description: true }).partial();

export function registerImportRuleRoutes(route: RouteRegistrar, runtime: Runtime) {
  route('GET', '/imports/channels', () => IMPORT_CHANNELS);
  route('POST', '/imports/detect', (request) => {
    const input = z
      .object({ url: z.string().min(1).max(8000), importRuleId: importRuleIdSchema.optional() })
      .strict()
      .parse(request.body);
    return detectImportLink(runtime, input.url, input.importRuleId);
  });
  route('GET', '/import-rules', (request) =>
    listImportRules(
      runtime,
      z.object({ q: z.string().max(260).optional() }).parse(request.query).q,
    ),
  );
  route('POST', '/import-rules', (request) => {
    const rule = createImportRule(runtime, importRuleInputSchema.parse(request.body));
    markRequestCommitted(request);
    return rule;
  });
  route('PUT', '/import-rules/:id', (request) => {
    const { expectedVersion, ...input } = importRuleInputSchema
      .extend({ expectedVersion: z.number().int().positive().optional() })
      .parse(request.body);
    const rule = updateImportRule(
      runtime,
      idParams.parse(request.params).id,
      input,
      expectedVersion,
    );
    markRequestCommitted(request);
    return rule;
  });
  route('PATCH', '/import-rules/:id', (request) => {
    const { enabled } = z.object({ enabled: z.boolean() }).strict().parse(request.body);
    const rule = enableImportRule(runtime, idParams.parse(request.params).id, enabled);
    markRequestCommitted(request);
    return rule;
  });
  route('POST', '/import-rules/:id/duplicate', (request) => {
    const { name, description } = duplicateInput.parse(request.body ?? {});
    const rule = duplicateImportRule(runtime, idParams.parse(request.params).id, name, description);
    markRequestCommitted(request);
    return rule;
  });
  route('POST', '/import-rules/:id/reset', (request) => {
    const rule = resetImportRule(runtime, idParams.parse(request.params).id);
    markRequestCommitted(request);
    return rule;
  });
  route('DELETE', '/import-rules/:id', (request) => {
    deleteImportRule(runtime, idParams.parse(request.params).id);
    markRequestCommitted(request);
    return { removed: true };
  });
}
