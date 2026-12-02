import { randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { CompanionTicket, CompanionTicketInput } from '@listening/contracts';

export const ASSET_TICKET_QUERY = 'assetTicket';
const MEDIA_LIFETIME_MS = 20 * 60_000;
const DOWNLOAD_LIFETIME_MS = 2 * 60_000;
const MAX_TICKETS = 512;
const mediaPath =
  /^\/api\/v1\/(?:media\/[\w-]+|materials\/[\w-]+\/video-source\/(?:frame|playback))$/;
const downloadPath =
  /^\/(?:(?:backups|exports)\/[\w-]+|revisions\/[\w-]+\/subtitle-export\/(?:source|translation|bilingual-en-zh|bilingual-zh-en)\/utf8(?:-bom)?)\/download$/;

export function isCompanionDownloadPath(path: string) {
  return downloadPath.test(path);
}

interface IssuedTicket extends CompanionTicket {
  authority: string;
  path: string | null;
}

/** Process-local, resource-limited credentials for browser elements that cannot send headers. */
export class AssetTickets {
  private readonly issued = new Map<string, IssuedTicket>();

  constructor(private readonly now = Date.now) {}

  issue(input: CompanionTicketInput, authority: string): CompanionTicket {
    const now = this.now();
    const path = input.kind === 'download' ? `/api/v1${input.path}` : null;
    const prior =
      input.kind === 'media' && input.previousTicket
        ? this.issued.get(input.previousTicket)
        : undefined;
    const ticket =
      prior && prior.expiresAt > now && prior.authority === authority && prior.path === null
        ? prior.ticket
        : randomBytes(24).toString('base64url');
    const expiresAt = now + (path === null ? MEDIA_LIFETIME_MS : DOWNLOAD_LIFETIME_MS);
    for (const [key, value] of this.issued) if (value.expiresAt <= now) this.issued.delete(key);
    this.issued.delete(ticket);
    if (this.issued.size >= MAX_TICKETS) {
      const oldest = this.issued.keys().next();
      if (!oldest.done) this.issued.delete(oldest.value);
    }
    this.issued.set(ticket, { ticket, expiresAt, authority, path });
    return { ticket, expiresAt };
  }

  authorize(request: FastifyRequest, authority: string): boolean {
    if (request.method !== 'GET' && request.method !== 'HEAD') return false;
    const [path, query] = request.url.split('?', 2);
    const token = new URLSearchParams(query).get(ASSET_TICKET_QUERY);
    if (!token) return false;
    const ticket = this.issued.get(token);
    if (!ticket || ticket.authority !== authority || ticket.expiresAt <= this.now()) return false;
    return ticket.path === null ? mediaPath.test(path) : ticket.path === path;
  }
}
