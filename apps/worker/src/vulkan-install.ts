import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { findExecutable } from '@listening/platform';
import { runTool, vulkanModulePath } from '@listening/runtime';
import { downloadFfmpegAsset } from './ffmpeg-download.js';

const version = '1.2.0-rc.3';
const packages = [
  ['whisper.node', 1617234, '5b2b8df84ad03267ad16be9f1a427c8528c87ac6f92023d67fe05bd0dd650bfd'],
  [
    'node-whisper-win32-x64-vulkan',
    12532789,
    '63269348b3e20e3d439dcd8805e79266dc274337ad6eb62304d3a50642f35246',
  ],
] as const;

export async function installVulkanAddon(
  stage: string,
  request: typeof fetch,
  signal: AbortSignal,
) {
  const tar = findExecutable('tar', [], { allowedExtensions: ['.exe'] });
  if (!tar) throw new Error('Windows tar.exe is required to unpack the Vulkan runtime.');
  for (const [name, size, sha256] of packages) {
    const tarball = name + '-' + version + '.tgz';
    const part = join(stage, tarball);
    const target = join(stage, 'node_modules', '@fugood', name);
    await mkdir(target, { recursive: true });
    await downloadFfmpegAsset({
      url: new URL('https://registry.npmjs.org/@fugood/' + name + '/-/' + tarball),
      part,
      maxBytes: size,
      bytes: size,
      sha256,
      source: 'npm',
      request,
      signal,
      progress: () => {},
    });
    await runTool(tar, ['-xf', part, '-C', target, '--strip-components', '1'], 30000, signal);
    await rm(part, { force: true });
  }
  await runTool(
    process.execPath,
    [
      '-e',
      "const addon = require(process.argv[1]); addon.loadWhisperModule('vulkan').then(() => {}, (error) => { console.error(error.message); process.exitCode = 1; });",
      vulkanModulePath(stage),
    ],
    15000,
    signal,
  );
}
