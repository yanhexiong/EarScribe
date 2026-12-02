import { execFile } from 'node:child_process';
import { readFile, readdir, statfs } from 'node:fs/promises';
import { cpus, freemem, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type {
  GPUHardware,
  LocalHardware,
  LocalHardwareRecommendation,
  NPUHardware,
} from '@listening/contracts';
import { extensionsDirectory, findExecutable } from '@listening/platform';
import {
  amdArchitecture,
  recommendLocalHardware,
} from '../../../apps/desktop/bootstrap/hardware-rules.mjs';
import { projectRoot } from './config.js';

export { amdArchitecture, recommendLocalHardware };
const run = promisify(execFile);
const gib = 1024 ** 3;
const opts = { windowsHide: true, timeout: 5000, encoding: 'utf8' as const };
const virtualGpu =
  /gameviewer|mumu|parsec|microsoft.*(?:basic|remote|indirect)|citrix|vmware|virtualbox|virtual.*(?:display|gpu|adapter)|oray|iddsample|spacedesk|remote display|hyper-v|qxl|virtio/iu;
const cache = new Map<string, { expires: number; pending: Promise<LocalHardwareRecommendation> }>();

export function hardwareRecommendation(refresh = false, directory = extensionsDirectory()) {
  const saved = cache.get(directory);
  if (saved && !refresh && saved.expires > Date.now()) return saved.pending;
  const pending = probeLocalHardware(directory).then(recommendLocalHardware);
  cache.set(directory, { expires: Date.now() + 20_000, pending });
  return pending;
}

export function classifyGpu(name: string): GPUHardware['vendor'] {
  if (/nvidia|geforce|quadro/iu.test(name)) return 'nvidia';
  if (/amd|radeon/iu.test(name)) return 'amd';
  if (/intel|iris/iu.test(name)) return 'intel';
  return 'other';
}

async function freeDisk(directory: string) {
  let path = directory;
  for (;;) {
    try {
      const fs = await statfs(path, { bigint: true });
      return Number(fs.bavail * fs.bsize) / gib;
    } catch {
      const parent = dirname(path);
      if (parent === path) return null;
      path = parent;
    }
  }
}

function gpu(name: string, fields: Partial<GPUHardware> = {}): GPUHardware {
  const vendor = classifyGpu(name);
  return {
    name,
    vendor,
    discrete: null,
    status: 'ready',
    vramBytes: null,
    architecture: null,
    driverVersion: null,
    cudaCompute: null,
    ...fields,
  };
}

export function normalizeGpuInventory(rows: GPUHardware[]) {
  return rows
    .filter((row) => row.name && !virtualGpu.test(row.name))
    .map((row) => ({
      ...row,
      architecture: row.vendor === 'amd' ? amdArchitecture(row.name) : row.architecture,
    }));
}

async function nvidiaGpus() {
  const tool = findExecutable('nvidia-smi');
  if (!tool) return [];
  const result = await run(
    tool,
    ['--query-gpu=name,memory.total,driver_version,compute_cap', '--format=csv,noheader,nounits'],
    opts,
  ).catch(() => null);
  return (
    result?.stdout
      .trim()
      .split(/\r?\n/u)
      .flatMap((line) => {
        const [name, memory, driver, compute] = line.split(',').map((value) => value.trim());
        return name
          ? [
              gpu(name, {
                discrete: true,
                vramBytes: Number(memory) * 1024 ** 2 || null,
                driverVersion: driver ?? null,
                cudaCompute: Number(compute) || null,
              }),
            ]
          : [];
      }) ?? []
  );
}

async function linuxInventory(): Promise<{ gpus: GPUHardware[]; npus: NPUHardware[] }> {
  const read = (path: string) =>
    readFile(path, 'utf8').then(
      (value) => value.trim(),
      () => '',
    );
  const nvidia = await nvidiaGpus();
  const drm = '/sys/class/drm';
  const cards = (await readdir(drm).catch(() => [])).filter((value) => /^card\d+$/u.test(value));
  const other = await Promise.all(
    cards.map(async (card) => {
      const path = join(drm, card, 'device');
      const [id, name, bytes, device] = await Promise.all(
        ['vendor', 'product_name', 'mem_info_vram_total', 'device'].map((file) =>
          read(join(path, file)),
        ),
      );
      const vendors: Record<string, GPUHardware['vendor']> = {
        '0x1002': 'amd',
        '0x8086': 'intel',
        '0x10de': 'nvidia',
      };
      const vendor = vendors[id];
      if (!vendor || (vendor === 'nvidia' && nvidia.length)) return [];
      const title =
        name ||
        {
          amd: 'AMD Radeon',
          intel: 'Intel Graphics',
          nvidia: 'NVIDIA Graphics',
          other: 'Graphics',
        }[vendor] +
          ' (' +
          device +
          ')';
      return [
        gpu(title, {
          vendor,
          vramBytes: Number(bytes) || null,
          discrete: vendor === 'nvidia' ? true : null,
        }),
      ];
    }),
  );
  const accelerators = await readdir('/sys/class/accel').catch(() => []);
  const npus = (
    await Promise.all(
      accelerators
        .filter((name) => /^accel\d+$/u.test(name))
        .map(async (name): Promise<NPUHardware | null> => {
          const id = await read(join('/sys/class/accel', name, 'device/vendor'));
          if (id === '0x8086') return { name: 'Intel AI Boost', vendor: 'intel', status: 'ready' };
          if (id === '0x1022') return { name: 'AMD Ryzen AI', vendor: 'amd', status: 'ready' };
          if (id === '0x17cb')
            return { name: 'Qualcomm Hexagon', vendor: 'qualcomm', status: 'ready' };
          return null;
        }),
    )
  ).filter((npu): npu is NPUHardware => Boolean(npu));
  return { gpus: [...nvidia, ...other.flat()], npus };
}

async function unixCpu() {
  if (process.platform === 'linux') {
    const info = await readFile('/proc/cpuinfo', 'utf8').catch(() => '');
    const keys = new Set(
      info.split(/\n\n/u).flatMap((entry) => {
        const physical = /^physical id\s*:\s*(\d+)/mu.exec(entry)?.[1];
        const core = /^core id\s*:\s*(\d+)/mu.exec(entry)?.[1];
        return physical !== undefined && core !== undefined ? [physical + ':' + core] : [];
      }),
    );
    return { cores: keys.size || null, avx2: info ? /\bavx2\b/u.test(info) : null };
  }
  if (process.platform === 'darwin') {
    const results = await Promise.all(
      ['hw.physicalcpu', 'machdep.cpu.leaf7_features'].map((key) =>
        run('/usr/sbin/sysctl', ['-n', key], opts).then(
          (result) => result.stdout,
          () => '',
        ),
      ),
    );
    return { cores: Number(results[0]) || null, avx2: /\bAVX2(?:\.0)?\b/u.test(results[1]) };
  }
  return { cores: null, avx2: null };
}

export async function probeLocalHardware(directory: string): Promise<LocalHardware> {
  const disk = await freeDisk(directory);
  if (process.platform === 'win32') {
    // Windows Store execution aliases can be launched but do not stat as regular files.
    const pwsh =
      findExecutable('pwsh', [
        join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7'),
      ]) ?? 'pwsh.exe';
    const result = await run(
      pwsh,
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-File',
        join(projectRoot(), 'scripts', 'windows-hardware.ps1'),
      ],
      {
        ...opts,
        timeout: 9000,
        env: { ...process.env, LISTENING_HARDWARE_DISK: directory },
      },
    ).catch(() => null);
    if (result) {
      try {
        const detected = JSON.parse(result.stdout) as LocalHardware;
        return { ...detected, disk: { freeGiB: disk }, gpus: normalizeGpuInventory(detected.gpus) };
      } catch {
        /* Continue with the basic OS inventory. */
      }
    }
  }
  const [details, inventory] = await Promise.all([
    unixCpu(),
    process.platform === 'linux'
      ? linuxInventory()
      : nvidiaGpus().then((gpus) => ({ gpus, npus: [] })),
  ]);
  return {
    platform: process.platform,
    arch: process.arch,
    cpu: { name: cpus()[0]?.model ?? 'CPU', threads: cpus().length || 1, ...details },
    ram: { totalGiB: totalmem() / gib, freeGiB: freemem() / gib },
    disk: { freeGiB: disk },
    gpus: normalizeGpuInventory(inventory.gpus),
    npus: inventory.npus,
  };
}
