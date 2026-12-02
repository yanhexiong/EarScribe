import { expect, it } from 'vitest';
import type { GPUHardware, LocalHardware } from '@listening/contracts';
import {
  amdArchitecture,
  normalizeGpuInventory,
  recommendLocalHardware,
} from './local-hardware.js';
import { chooseInferenceDevices } from './inference-runtimes.js';

const gib = 1024 ** 3;
const gpu = (name: string, vendor: GPUHardware['vendor'], vramBytes: number): GPUHardware => ({
  name,
  vendor,
  vramBytes,
  status: 'ready',
  discrete: true,
  dx12: true,
  architecture: amdArchitecture(name),
  driverVersion: '32.0.21045.16010',
  cudaCompute: null,
});
const amd = gpu('AMD Radeon RX 6600 LE', 'amd', 8573157376);
const windows: LocalHardware = {
  platform: 'win32',
  arch: 'x64',
  cpu: { name: 'Intel Core Ultra', cores: 24, threads: 24, avx2: true },
  ram: { totalGiB: 15.72, freeGiB: 7 },
  disk: { freeGiB: 30 },
  gpus: [amd],
  npus: [{ name: 'Intel(R) AI Boost', vendor: 'intel', status: 'ready' }],
};

it('keeps physical 64-bit VRAM and filters virtual display inventory', () => {
  const virtual = [
    'GameViewer Virtual Display Adapter',
    'MuMu Virtual Display Adapter',
    'Parsec Display',
    'Microsoft Basic Display Adapter',
    'Microsoft Remote Display Adapter',
    'Citrix Adapter',
    'VMware SVGA',
    'VirtualBox Graphics Adapter',
    'OrayIddDriver',
    'IddSampleDriver',
  ];
  expect(normalizeGpuInventory([...virtual.map((name) => gpu(name, 'other', 0)), amd])).toEqual([
    amd,
  ]);
  expect(amd.vramBytes).toBeGreaterThan(2 ** 32);
});

it('recommends CPU, Intel NPU and Radeon with ROCm caveats specific to generation and OS', () => {
  const result = recommendLocalHardware(windows);
  expect(result.overallVerdict).toBe('strongly_recommended');
  expect(result.recommendedModels).toEqual(['small.en', 'large-v3-turbo']);
  expect(
    result.profiles.filter((profile) => profile.recommended).map((profile) => profile.id),
  ).toEqual(['cpu', 'openvino', 'directml']);
  expect(result.profiles[2]?.caveat?.en).toMatch(/RDNA 2.*outside Windows ROCm/);
  expect(amdArchitecture('AMD Radeon RX 7900 XTX')).toBe('RDNA 3');
  expect(amdArchitecture('AMD Radeon RX 9070 XT')).toBe('RDNA 4');
  expect(
    recommendLocalHardware({ ...windows, gpus: [gpu('Radeon RX 9070 XT', 'amd', 16 * gib)] })
      .profiles[2]?.caveat?.en,
  ).toContain('Optional ROCm/HIP');
  expect(
    recommendLocalHardware({ ...windows, platform: 'linux' }).profiles[2]?.caveat?.en,
  ).toContain('selected Radeon models');
  expect(
    recommendLocalHardware({ ...windows, ram: { totalGiB: 4, freeGiB: 2 } }).overallVerdict,
  ).toBe('not_recommended');
});

it('prefers supported CUDA, avoids stale NPU drivers and produces an explicit CPU fallback plan', () => {
  const host = recommendLocalHardware({
    ...windows,
    gpus: [{ ...gpu('NVIDIA GeForce RTX 2060', 'nvidia', 6 * gib), cudaCompute: 7.5 }],
    npus: [{ name: 'Intel AI Boost', vendor: 'intel', status: 'driver_issue' }],
  });
  expect(host.profiles[3]).toMatchObject({ supported: true, recommended: true });
  expect(host.profiles[1]).toMatchObject({ supported: true, recommended: false });
  expect(chooseInferenceDevices('speech', 'auto', ['openvino', 'cuda'], host)).toEqual([
    'cuda',
    'cpu',
  ]);
  expect(
    chooseInferenceDevices('speech', 'directml', ['directml'], recommendLocalHardware(windows)),
  ).toEqual(['vulkan', 'cpu']);
  expect(chooseInferenceDevices('ocr', 'openvino-npu', [], host, true)).toEqual(['openvino-npu']);
  expect(
    chooseInferenceDevices(
      'ocr',
      'auto',
      ['openvino', 'directml'],
      recommendLocalHardware(windows),
    ),
  ).toEqual(['directml', 'openvino-npu', 'cpu']);
});
