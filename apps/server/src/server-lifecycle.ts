import type { FastifyInstance } from 'fastify';
import type { ServerContext } from './server-context.js';
import { BinaryRouteResponse, runRouteHandler, type RouteRegistrar } from './route-adapter.js';
import { derivedRebuildingEnvelope } from './derived-readiness.js';
import { authorizeServerRequest, type ServerAccessConfiguration } from './server-access.js';
import type { AssetTickets } from './companion-tickets.js';

const todayPlanRoute = '/api/v1/daily-plan/today';

export function installServerHooks(
  server: FastifyInstance,
  context: ServerContext,
  access: ServerAccessConfiguration,
  tickets: AssetTickets,
): void {
  const { store } = context.runtime;
  const { activeWrites, activeHandlers } = context.activity;
  server.addHook('onResponse', async (req) => {
    if (!activeHandlers.has(req.id)) activeWrites.delete(req.id);
  });
  server.addHook('onRequestAbort', async (req) => {
    if (!activeHandlers.has(req.id)) activeWrites.delete(req.id);
  });
  server.addHook('onTimeout', async (req) => {
    if (!activeHandlers.has(req.id)) activeWrites.delete(req.id);
  });
  server.addHook('onRequest', async (req, reply) => {
    if (!authorizeServerRequest(access, tickets, req, reply)) return reply;
    const mayWrite =
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.routeOptions.url === todayPlanRoute;
    if (
      mayWrite &&
      (context.activity.updateReservedUntil ?? 0) > Date.now() &&
      req.routeOptions.url !== '/api/v1/updates/native'
    )
      return reply.code(503).send({ error: { code: 'update_pending', message: 'Update pending' } });
    if (mayWrite && store.get('maintenance', 'active'))
      return reply.code(503).send({
        error: { code: 'maintenance', message: '数据恢复中，请稍后重试' },
        requestId: req.id,
      });
    if (mayWrite) activeWrites.add(req.id);
  });
  server.options('/api/v1/*', (_req, reply) => reply.code(204).send());
  server.addHook('onSend', async (request, reply) => {
    if (
      request.routeOptions.url === todayPlanRoute ||
      (access.tokenDigest && request.url.startsWith('/api/'))
    )
      reply.header('Cache-Control', 'private, no-store');
  });
}

export function createRouteRegistrar(
  server: FastifyInstance,
  context: ServerContext,
): RouteRegistrar {
  const { activeWrites, activeHandlers } = context.activity;
  return (method, url, handler, policy = {}) =>
    server.route({
      method,
      url: '/api/v1' + url,
      handler: async (req, reply) => {
        activeHandlers.add(req.id);
        try {
          let data: unknown;
          try {
            data = await runRouteHandler(req, reply, policy, () => handler(req));
          } catch (error) {
            const rebuilding = derivedRebuildingEnvelope(error, req.id);
            if (!rebuilding) throw error;
            reply.header('Cache-Control', 'no-store');
            return rebuilding;
          }
          if (data instanceof BinaryRouteResponse)
            return reply
              .header('Cache-Control', 'private, no-store')
              .type(data.contentType)
              .send(data.body);
          if (data && typeof data === 'object' && 'jobId' in data) reply.code(202);
          return { data, requestId: req.id };
        } finally {
          activeHandlers.delete(req.id);
          activeWrites.delete(req.id);
        }
      },
    });
}
