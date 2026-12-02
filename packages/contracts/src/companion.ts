/** Server-side status visible to an authorized client. Never contains a credential. */
export interface CompanionConnectionInfo {
  mode: 'local' | 'paired';
  addresses: string[];
}

export type CompanionTicketInput =
  { kind: 'media'; previousTicket?: string } | { kind: 'download'; path: string };

export interface CompanionTicket {
  ticket: string;
  /** Unix time in milliseconds. */
  expiresAt: number;
}
