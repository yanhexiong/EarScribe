import type { RouteRegistrar as Route } from './route-adapter.js';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { markRequestCommitted, requestSignal } from './request-scope.js';

import {
  readNetworkProxyConfig,
  readNetworkProxySettings,
  recordNetworkProxyTest,
  testNetworkProxy,
  updateNetworkProxyConfig,
  type Runtime,
} from '@listening/runtime';

export function registerNetworkProxyRoutes(route: Route, runtime: Runtime): void {
  route('GET', '/network-proxy', () => readNetworkProxyConfig(runtime.dir));

  route('PUT', '/network-proxy', (request) => {
    const input = z
      .object({
        expectedVersion: z.number().int().positive(),
        enabled: z.boolean(),
        bypassDomestic: z.boolean().optional(),
        url: z.string().max(2048),
        username: z.string().max(255).optional(),
        password: z.string().max(2000).optional(),
        clearCredentials: z.boolean().optional(),
      })
      .strict()
      .parse(request.body ?? {});
    return updateNetworkProxyConfig(runtime.dir, input);
  });

  route(
    'POST',
    '/network-proxy/test',
    async (request) => {
      const testedVersion = readNetworkProxySettings(runtime.dir).version;
      const signal = requestSignal(request);
      const result = await testNetworkProxy(runtime.dir, { signal });
      signal.throwIfAborted();
      recordNetworkProxyTest(runtime.dir, result, testedVersion);
      markRequestCommitted(request);
      return result;
    },
    { processingTimeoutMs: 10_000 },
  );
}
