import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { manifestSchema } from '../packages/contracts/src/updates.ts';
const [edition, dir, commit] = process.argv.slice(2);
const version = JSON.parse(readFileSync('package.json')).version;
const windows = edition === 'windows',
  tag = (windows ? 'v' : 'web-v') + version;
const name = windows
  ? 'EarScribe_' + version + '_x64-setup.exe'
  : 'earscribe-web-' + version + '.tar.gz';
const payload = readFileSync(join(dir, name)),
  sha256 = createHash('sha256').update(payload).digest('hex');
const notesMarkdown = readFileSync('docs/release-notes/' + version + '.md', 'utf8').trim();
const manifest = manifestSchema.parse({
  schemaVersion: 1,
  edition,
  tag,
  version,
  channel: version.split('+')[0].includes('-') ? 'preview' : 'stable',
  publicCommit: commit,
  notesMarkdown,
  assets: [{ name, kind: windows ? 'nsis' : 'web-tar-gz', sizeBytes: payload.length, sha256 }],
});
writeFileSync(join(dir, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n');
writeFileSync(join(dir, 'SHA256SUMS.txt'), sha256 + '  ' + name + '\n');
