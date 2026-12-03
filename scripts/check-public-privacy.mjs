import { createHash } from 'node:crypto';
import { readFileSync, existsSync, readdirSync, lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const policy = new URL('./private-release-policy.json', import.meta.url);
const privateTerms = existsSync(policy) ? JSON.parse(readFileSync(policy)).identifiers : [];
const vocab = new Set([
  'packages/materials/src/data/README.md',
  'packages/materials/src/data/wordninja-LICENSE.txt',
  'packages/materials/src/data/wordninja-frequency.json',
]);
// Digests of reviewed synthetic test inputs in the public baseline.
const reviewedFixtures = {
  'apps/server/src/local-speech-routes.test.ts':
    'c40a7365798797bed0ed0b695b5ff7dc680afe6e2141ab751eb774d0d98878db',
  'apps/server/src/proxy-routes.test.ts':
    '53f54f00d7eeef91377e43f2af3977604710aea78d2aaf0875d8c2ea736dedf5',
  'apps/server/src/server.test.ts':
    '520606b09bac4035e028ce23794c85f8c536adef04d5dc2a9a8324568d2907e6',
  'apps/web/src/api/transport.test.ts':
    '1e12308b08102c03c74e592c530055ea9ae85b6e64c692182cd5fedb95e47c02',
  'packages/runtime/src/external-audio.test.ts':
    '3b963c8a1fce9f1650a3e38960aa2d6e4723808d947ac8e65f2d8a3e7795cdea',
  'packages/runtime/src/local-model-download.test.ts':
    'c5299c586c3b44bbb7e25697b19a4aae6f08462c32b6d59e5fbd56df27c3713e',
  'packages/runtime/src/network-proxy.test.ts':
    '6cc2f964d05758bae495fac13655e5801c1f6efb84a97e0e843f7b234b0553de',
  'packages/runtime/src/task-failure.test.ts':
    '1c6b3a377e5943830c940bff569b08559db938d686e5c564303d96bbcb7ab15d',
  'packages/runtime/src/video-import.test.ts':
    '45d8f67860ae7359b3b1dd9ea2e75a5b9b8a85728e1cbbb5da680e3bd38fafda',
  'packages/sources/src/sources.test.ts':
    '2d610670db75b07d008660446f327eb7fab5c4b01eb1b54aa7f64f508be65c06',
  'scripts/fixtures/round7-production-alignment.json':
    '967e5c6c51fe0801440564f9e787a25d7ee01ec6f6f64f615fd63df2efb862d8',
  'scripts/fixtures/round8-alignment.json':
    'ccaccbde457b60cad879f9ef2ce034d5b450d1e883f9c8b490d3bc23bc8636bb',
  'scripts/fixtures/round9-alignment.json':
    'e2fa54069e1e5df37d1050035f397fc2da656fc9c55d7ce8b7a29aa149458a87',
  'scripts/fixtures/round10-acceptance.json':
    '33ec088bfcf669282a04cbce3bdff8a0ed21ce5e36b5f39606b63cada0d48486',
  'scripts/fixtures/round11-acceptance.json':
    'fbfddc91d4734c57f8e6fb8c77865499fa06d9066324a9a9c9bbf79c3bebe487',
  'scripts/fixtures/round12-acceptance.json':
    '67cc7f2d0baa0e301f2f85d06cedffe4915f296ffe81ca8469f1078b8ec8f2ea',
  'scripts/fixtures/round13-acceptance.json':
    'b167aa20d79cd47c9ebe3f50c73df97021870bbcf9115162f630590da6471b09',
};
export function inspectPublic(path, blob) {
  if (
    !vocab.has(path) &&
    /(?:^|\/)(?:data|extension|artifacts|books|\.git|secrets\.json|network\.json|\.env(?:\..*)?|node_modules)(?:\/|$)|\.(?:sqlite3?|db|mp3|m4b|pdf|pem|pfx|key)(?:$|-)/i.test(
      path,
    )
  )
    throw Error('Private path: ' + path);
  if (blob.length > 5 * 1024 * 1024) throw Error('Large blob: ' + path);
  const raw = blob.toString('utf8');
  // Historical timing fixtures contain decimal timestamps with incidental digit substrings.
  const reviewed =
    Object.hasOwn(reviewedFixtures, path) &&
    createHash('sha256').update(raw.replaceAll('\r\n', '\n')).digest('hex') ===
      reviewedFixtures[path];
  const content =
    reviewed && path.endsWith('.json')
      ? raw.replace(/(:\s*)-?\d+(?:\.\d+)?(?=\s*[,}])/g, '$1#')
      : raw;
  for (const term of privateTerms)
    if ((path + '\n' + content).toLowerCase().includes(term.toLowerCase()))
      throw Error('Private identifier in ' + path);
  const key =
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{30,}|sk-(?:proj-)?[A-Za-z0-9_-]{32,}/;
  const credentialUrl = /[a-z][a-z0-9+.-]*:\/\/[^/\s:@'"]+:[^\s/@'"]+@/i;
  if (
    key.test(content) ||
    (credentialUrl.test(content) && !(reviewed && path.endsWith('.test.ts')))
  )
    throw Error('Credential pattern in ' + path);
}
export function scanDirectory(root, dir = '') {
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = dir ? dir + '/' + e.name : e.name;
    if (e.isSymbolicLink()) throw Error('Link: ' + path);
    if (e.isDirectory()) scanDirectory(root, path);
    else {
      const full = join(root, path);
      if (lstatSync(full).size > 5 * 1024 * 1024) throw Error('Large blob: ' + path);
      inspectPublic(path, readFileSync(full));
    }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw Error('Pass an isolated source export directory');
  scanDirectory(resolve(process.argv[2]));
}
