import { z } from 'zod';

export const RELEASE_REPO = 'yanhexiong/EarScribe';
const integer = '(?:0|[1-9][0-9]*)';
const identifier = '(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)';
export const releaseVersion = z
  .string()
  .max(96)
  .regex(
    new RegExp(
      '^' +
        integer +
        '\\.' +
        integer +
        '\\.' +
        integer +
        '(?:-' +
        identifier +
        '(?:\\.' +
        identifier +
        ')*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$',
    ),
  );
export function compareVersions(left: string, right: string) {
  function parts(input: string) {
    const version = releaseVersion.parse(input).split('+')[0];
    const dash = version.indexOf('-');
    return {
      core: (dash < 0 ? version : version.slice(0, dash)).split('.').map(BigInt),
      pre: dash < 0 ? [] : version.slice(dash + 1).split('.'),
    };
  }
  const a = parts(left),
    b = parts(right);
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] > b.core[i] ? 1 : -1;
  if (!a.pre.length || !b.pre.length) return Number(!a.pre.length) - Number(!b.pre.length);
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i],
      y = b.pre[i];
    if (x === y) continue;
    const xn = /^\d+$/.test(x),
      yn = /^\d+$/.test(y);
    if (xn && yn) return BigInt(x) > BigInt(y) ? 1 : -1;
    return xn !== yn ? (xn ? -1 : 1) : x > y ? 1 : -1;
  }
  return a.pre.length - b.pre.length;
}
export const editionSchema = z.enum(['windows', 'web']);
export type UpdateEdition = z.infer<typeof editionSchema>;
export const MAX_UPDATE_BYTES = 512 * 1024 * 1024;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const identity = {
  schemaVersion: z.literal(1),
  edition: editionSchema,
  version: releaseVersion,
  tag: z.string().max(104),
  channel: z.enum(['stable', 'preview']),
};
function coherent(v: { edition: UpdateEdition; version: string; tag: string; channel: string }) {
  return (
    v.tag === (v.edition === 'windows' ? 'v' : 'web-v') + v.version &&
    v.channel === (v.version.split('+')[0].includes('-') ? 'preview' : 'stable')
  );
}
export const pointerSchema = z
  .strictObject({
    ...identity,
    manifestSha256: digest,
    publishedAt: z.iso.datetime({ offset: true }),
  })
  .refine(coherent);
export const assetSchema = z.strictObject({
  kind: z.enum(['nsis', 'web-tar-gz']),
  name: z.string().max(160),
  sizeBytes: z.number().int().positive().max(MAX_UPDATE_BYTES),
  sha256: digest,
});
export const manifestSchema = z
  .strictObject({
    ...identity,
    publicCommit: z.string().regex(/^[a-f0-9]{40}$/),
    notesMarkdown: z.string().max(65536),
    signature: z
      .strictObject({
        algorithm: z.enum(['minisign', 'ed25519']),
        keyId: z.string().min(1).max(128),
        value: z.string().min(1).max(4096),
      })
      .nullish(),
    assets: z.array(assetSchema).length(1),
  })
  .refine(coherent)
  .refine((m) => {
    const a = m.assets[0];
    return m.edition === 'windows'
      ? a.kind === 'nsis' && a.name === 'EarScribe_' + m.version + '_x64-setup.exe'
      : a.kind === 'web-tar-gz' && a.name === 'earscribe-web-' + m.version + '.tar.gz';
  });
export type ReleaseManifest = z.infer<typeof manifestSchema>;
export type UpdatePointer = z.infer<typeof pointerSchema>;
export type UpdateAsset = z.infer<typeof assetSchema>;
export type Distribution = 'windows-nsis' | 'windows-portable-debug' | 'dev' | 'web';
export const updatePreferences = z.strictObject({
  autoCheck: z.boolean(),
  includePrerelease: z.boolean(),
  skippedVersion: releaseVersion.nullable(),
  snoozedUntil: z.number().int().nonnegative().nullable(),
  downloadMirror: z
    .string()
    .max(256)
    .refine((value) => {
      try {
        const u = new URL(value);
        return (
          u.protocol === 'https:' &&
          u.origin === value &&
          !u.port &&
          !u.username &&
          !u.password &&
          /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(u.hostname) &&
          !/\.(?:local|internal|localhost|test|invalid)$/i.test(u.hostname)
        );
      } catch {
        return false;
      }
    })
    .nullable(),
});
export type UpdatePreferences = z.infer<typeof updatePreferences>;
export interface ReleaseCandidate {
  version: string;
  tag: string;
  publishedAt: string;
  notesMarkdown: string;
  asset: UpdateAsset | null;
  channel: 'stable' | 'preview';
}
export interface UpdateStatus {
  version: string;
  mode: Distribution;
  preferences: UpdatePreferences;
  candidate: ReleaseCandidate | null;
  lastCheck: number;
  nextCheck: number;
  phase:
    | 'idle'
    | 'checking'
    | 'available'
    | 'downloading'
    | 'verifying'
    | 'verified'
    | 'ready'
    | 'installing'
    | 'error';
  error: 'network' | 'integrity' | 'busy' | 'rate-limit' | 'storage' | null;
  downloaded: number;
  bytesPerSecond: number;
}
export function releasePage(tag: string) {
  return 'https://github.com/' + RELEASE_REPO + '/releases/tag/' + encodeURIComponent(tag);
}
export function releaseAsset(tag: string, name: string) {
  return (
    'https://github.com/' +
    RELEASE_REPO +
    '/releases/download/' +
    encodeURIComponent(tag) +
    '/' +
    encodeURIComponent(name)
  );
}
