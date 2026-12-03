import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { releaseVersion } from '../packages/contracts/src/updates.ts';

export function syncVersion(root, requested) {
  const read = (path) => readFileSync(join(root, path), 'utf8');
  const check = requested === '--check';
  const version = releaseVersion.parse(
    check ? JSON.parse(read('package.json')).version : requested,
  );
  const manifests = ['package.json'];
  for (const tree of ['apps', 'packages'])
    for (const dir of readdirSync(join(root, tree), { withFileTypes: true })) {
      const path = tree + '/' + dir.name + '/package.json';
      if (dir.isDirectory() && existsSync(join(root, path))) manifests.push(path);
    }
  const native = 'apps/desktop/src-tauri/';
  const files = new Map();
  function replace(path, pattern) {
    const source = read(path);
    if (!pattern.test(source)) throw Error('Missing version in ' + path);
    const next = source.replace(pattern, (_, prefix) => prefix + version + '"');
    if (next !== source) files.set(path, next);
  }
  if (existsSync(join(root, native))) {
    manifests.push(native + 'tauri.conf.json');
    replace(native + 'Cargo.toml', /(\[package\][^[]*?\nversion = ")[^"]+"/);
    replace(
      native + 'Cargo.lock',
      /(\[\[package\]\]\r?\nname = "listening-desktop"\r?\nversion = ")[^"]+"/,
    );
  }
  for (const path of manifests) replace(path, /^(  "version": ")[^"]+"/m);
  if (check && files.size) throw Error('Version drift: ' + [...files.keys()].join(', '));
  for (const [path, content] of files) writeFileSync(join(root, path), content);
  return version;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  console.log(syncVersion(process.cwd(), process.argv[2]));
