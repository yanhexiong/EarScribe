import { networkInterfaces } from 'node:os';
import type { CompanionConnectionInfo } from '@listening/contracts';
import { z } from 'zod';
import { isCompanionDownloadPath, type AssetTickets } from './companion-tickets.js';
import { HttpFailure } from './http-failure.js';
import type { RouteRegistrar } from './route-adapter.js';
import type { ServerAccessConfiguration } from './server-access.js';

const ticketInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('media'), previousTicket: z.string().length(32).optional() }).strict(),
  z
    .object({ kind: z.literal('download'), path: z.string().refine(isCompanionDownloadPath) })
    .strict(),
]);

export function registerCompanionRoutes(
  route: RouteRegistrar,
  config: ServerAccessConfiguration,
  tickets: AssetTickets,
) {
  route('GET', '/connection', (request): CompanionConnectionInfo => {
    const port = request.raw.socket.localPort ?? Number(process.env.LISTENING_PORT ?? 4317);
    if (!config.tokenDigest) return { mode: 'local', addresses: [`http://127.0.0.1:${port}`] };
    const hosts =
      config.host === '0.0.0.0' || config.host === '::'
        ? Object.values(networkInterfaces()).flatMap((addresses) =>
            (addresses ?? [])
              .filter((entry) => !entry.internal && entry.family === 'IPv4')
              .map((entry) => entry.address),
          )
        : [config.host];
    return {
      mode: 'paired',
      addresses: [...new Set(hosts)].map(
        (host) => `http://${host.includes(':') ? `[${host}]` : host}:${port}`,
      ),
    };
  });
  route('POST', '/connection/asset-ticket', (request) => {
    if (!config.tokenDigest) throw new HttpFailure(400, '请先启用多端接入。');
    return tickets.issue(ticketInput.parse(request.body), request.headers.host!.toLowerCase());
  });
}
