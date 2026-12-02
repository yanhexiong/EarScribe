const gib = 1024 ** 3;
const copy = (zh, en) => ({ 'zh-CN': zh, en });

export const runtimeRequirements = {
  cpu: copy(
    '最低 4 核、8 GiB 内存、2 GiB 磁盘。推荐 8 个以上线程、AVX2 和 16 GiB 内存。small.en、CTC 和 OCR 适合 CPU，large-v3-turbo 较慢。',
    'Minimum 4 cores, 8 GiB RAM and 2 GiB disk. Recommended 8+ threads, AVX2 and 16 GiB RAM. CPU is suitable for small.en, CTC and OCR. large-v3-turbo takes longer.',
  ),
  openvino: copy(
    '推荐配有 Intel AI Boost 的 Core Ultra，或配有 Arc／Iris Xe 的电脑。建议 16 GiB 内存和更新的驱动，可将任务交给低功耗加速器。',
    'Recommended Intel Core Ultra with Intel AI Boost, or Intel Arc/Iris Xe, plus 16 GiB RAM and current drivers for low-power offload.',
  ),
  directml: copy(
    '推荐 Windows DX12 显卡和至少 4 GiB 显存。large-v3-turbo 建议 8 GiB。支持 Radeon RX 6000／7000／9000、Intel Arc 和 NVIDIA。',
    'Recommended Windows DX12 GPU with 4+ GiB VRAM, or 8+ GiB for large-v3-turbo. Supports Radeon RX 6000/7000/9000, Intel Arc and NVIDIA.',
  ),
  cuda: copy(
    '推荐 RTX 2060 或更新的 Turing 架构以上显卡。建议至少 6 GiB 显存，large-v3-turbo 建议 8 GiB。',
    'Recommended RTX 2060 or newer (Turing+) with 6+ GiB VRAM, or 8+ GiB for large-v3-turbo.',
  ),
};

export const verdictLabels = {
  strongly_recommended: copy('强烈推荐部署', 'Strongly recommended'),
  recommended: copy('推荐部署', 'Recommended'),
  lightweight_only: copy('建议仅部署轻量模型', 'Lightweight models only'),
  not_recommended: copy('暂不推荐部署', 'Deployment discouraged'),
};

export const profileLabels = {
  cpu: copy('纯 CPU 端侧推理', 'Pure CPU'),
  openvino: copy('Intel NPU／核显 OpenVINO', 'Intel NPU / GPU OpenVINO'),
  directml: copy('AMD／通用 DirectML + Vulkan', 'AMD / universal DirectML + Vulkan'),
  cuda: copy('NVIDIA CUDA 12', 'NVIDIA CUDA 12'),
};

export function amdArchitecture(name) {
  const series = /(?:\bRX\s*|\bW)([5679])\d{3}(?:M|S|XT|XTX|GRE)?\b/i.exec(name)?.[1];
  return { 5: 'RDNA 1', 6: 'RDNA 2', 7: 'RDNA 3', 9: 'RDNA 4' }[series] ?? null;
}

function amdCaveat(gpus, platform) {
  const amd = gpus.filter((gpu) => gpu.vendor === 'amd');
  if (
    platform === 'win32' &&
    amd.some((gpu) => gpu.architecture === 'RDNA 2' && /\bRX\s*6/i.test(gpu.name))
  )
    return copy(
      '此 Radeon RX 6000（RDNA 2）不受 Windows ROCm／HIP SDK 支持。对齐与 OCR 使用 DirectML，Whisper 使用 Vulkan。',
      'This Radeon RX 6000 (RDNA 2) is outside Windows ROCm/HIP support. Alignment and OCR use DirectML; Whisper uses Vulkan.',
    );
  if (platform === 'win32' && amd.some((gpu) => ['RDNA 3', 'RDNA 4'].includes(gpu.architecture)))
    return copy(
      '优先使用 DirectML／Vulkan。ROCm／HIP 可选，具体支持取决于型号与驱动。',
      'DirectML/Vulkan are the primary backends. Optional ROCm/HIP support depends on the model and driver.',
    );
  if (platform === 'linux' && amd.length)
    return copy(
      '部分 Linux Radeon 型号可用 ROCm，取决于具体型号、驱动和系统。',
      'ROCm on Linux is available for selected Radeon models, driver versions and distributions.',
    );
  return copy(
    '字幕与对齐使用 DirectML，Whisper 需要 Vulkan 和相应 GGML 模型。',
    'Alignment and OCR use DirectML. Whisper requires Vulkan and the matching GGML model.',
  );
}

export function recommendLocalHardware(hardware) {
  const { cpu, ram, disk, platform, arch, gpus, npus } = hardware;
  const cpuMinimum =
    (cpu.cores ?? cpu.threads) >= 4 && ram.totalGiB >= 7.5 && (disk.freeGiB ?? 2) >= 2;
  const cpuRecommended =
    cpuMinimum && cpu.threads >= 8 && cpu.avx2 === true && ram.totalGiB >= 15.5;
  const desktopX64 = arch === 'x64' && (platform === 'win32' || platform === 'linux');
  const readyGpus = gpus.filter((gpu) => gpu.status === 'ready');
  const hasVram = (gpu, nominal) => (gpu.vramBytes ?? 0) >= (nominal - 0.25) * gib;
  const intelNpus = npus.filter((npu) => npu.vendor === 'intel' && npu.status === 'ready');
  const intelGpus = readyGpus.filter((gpu) => gpu.vendor === 'intel');
  const intelCpu = /intel/i.test(cpu.name) && cpu.avx2;
  const dmlGpus = readyGpus.filter(
    (gpu) =>
      gpu.dx12 === true ||
      (gpu.dx12 !== false && (['amd', 'intel', 'nvidia'].includes(gpu.vendor) || gpu.discrete)),
  );
  const cudaGpus = readyGpus.filter(
    (gpu) =>
      gpu.vendor === 'nvidia' &&
      (gpu.cudaCompute !== null
        ? gpu.cudaCompute >= 7.5
        : /RTX\s|T(?:400|600|1000)|GTX 16/i.test(gpu.name)),
  );
  const label = (gpu) =>
    gpu.vramBytes ? gpu.name + ' (' + (gpu.vramBytes / gib).toFixed(1) + ' GiB)' : gpu.name;
  const profile = (
    id,
    supported,
    recommended,
    targetDevices,
    estimatedDownloadBytes,
    reason,
    caveat,
    supportedPlatform = true,
  ) => ({
    id,
    supported,
    recommended,
    status: recommended
      ? 'recommended'
      : supported
        ? 'available'
        : supportedPlatform
          ? 'not_detected'
          : 'unsupported',
    targetDevices,
    estimatedDownloadBytes,
    requirement: runtimeRequirements[id],
    reason,
    caveat,
  });
  const openvino = desktopX64 && Boolean(intelNpus.length || intelGpus.length || intelCpu);
  const dml = platform === 'win32' && arch === 'x64' && Boolean(dmlGpus.length);
  const cuda = desktopX64 && Boolean(cudaGpus.length);
  const accelerated =
    (openvino && (intelNpus.length > 0 || intelGpus.length > 0)) ||
    (dml && dmlGpus.some((gpu) => hasVram(gpu, 4))) ||
    (cuda && cudaGpus.some((gpu) => hasVram(gpu, 6)));
  const overallVerdict = !cpuMinimum
    ? 'not_recommended'
    : cpuRecommended && accelerated
      ? 'strongly_recommended'
      : cpuRecommended || accelerated
        ? 'recommended'
        : 'lightweight_only';
  const explanation = {
    strongly_recommended: copy(
      '适合部署本地推理。安装推荐的加速环境，也可安装 CPU 作为通用备用。',
      'This machine is suited to local inference. Install the recommended accelerators and optionally add the CPU runtime as a general fallback.',
    ),
    recommended: copy(
      '当前配置适合本地推理，可先安装推荐环境和 small.en。',
      'This machine can run local inference. Start with a recommended runtime and small.en.',
    ),
    lightweight_only: copy(
      '建议先试用 small.en 和短音频。大型模型会占用更多内存和时间。',
      'Start with small.en and short recordings. Larger models take more memory and time.',
    ),
    not_recommended: copy(
      '当前核心数、内存或扩展盘空间低于最低参考配置。',
      'The current core count, RAM or free space on the extensions volume is below the minimum reference.',
    ),
  }[overallVerdict];
  const large =
    ram.totalGiB >= 15.5 &&
    (disk.freeGiB ?? 6) >= 6 &&
    ((dml && dmlGpus.some((gpu) => hasVram(gpu, 8))) ||
      (cuda && cudaGpus.some((gpu) => hasVram(gpu, 8))));
  return {
    ...hardware,
    overallVerdict,
    explanation,
    recommendedModels: cpuMinimum ? (large ? ['small.en', 'large-v3-turbo'] : ['small.en']) : [],
    profiles: [
      profile(
        'cpu',
        true,
        cpuRecommended || (cpuMinimum && !accelerated),
        [cpu.name],
        420e6,
        cpuMinimum
          ? copy(
              '适用于离线转写、CTC 对齐和字幕 OCR。',
              'Runs offline speech, CTC alignment and subtitle OCR.',
            )
          : copy('当前低于 CPU 最低参考配置。', 'Below the minimum CPU reference.'),
        null,
      ),
      profile(
        'openvino',
        openvino,
        openvino &&
          cpuMinimum &&
          ram.totalGiB >= 15.5 &&
          Boolean(intelNpus.length || intelGpus.length),
        [
          ...intelNpus.map((npu) => npu.name + ' (NPU)'),
          ...intelGpus.map(label),
          ...(intelCpu ? [cpu.name + ' (CPU)'] : []),
        ],
        580e6,
        openvino
          ? copy('可使用检测到的 Intel 设备。', 'Runs on the detected Intel devices.')
          : copy(
              '未检测到驱动就绪的 Intel 推理设备。',
              'No supported Intel inference device is ready.',
            ),
        copy(
          '自动模式优先用 DirectML 或 Intel GPU 处理动态字幕。NPU 初次运行或遇到新字幕尺寸时可能需要编译。Whisper 需要 OpenVINO IR。',
          'Automatic mode tries DirectML or Intel GPU first for subtitles. The NPU can compile on first run or when subtitle dimensions change. Whisper requires OpenVINO IR.',
        ),
        desktopX64,
      ),
      profile(
        'directml',
        dml,
        dml && cpuMinimum && dmlGpus.some((gpu) => hasVram(gpu, 4)) && !cuda,
        dml ? dmlGpus.map(label) : [],
        450e6,
        dml
          ? copy('检测到可用于 DirectML 的显卡。', 'Detected a Windows GPU suitable for DirectML.')
          : copy(
              '需要驱动就绪的 Windows DX12 显卡。',
              'Requires a Windows DX12 GPU with a working driver.',
            ),
        amdCaveat(gpus, platform),
        platform === 'win32' && arch === 'x64',
      ),
      profile(
        'cuda',
        cuda,
        cuda && cpuMinimum && cudaGpus.some((gpu) => hasVram(gpu, 6)),
        cuda ? cudaGpus.map(label) : [],
        1400e6,
        cuda
          ? copy(
              '检测到支持 CUDA 12 的 NVIDIA 显卡。',
              'Detected an NVIDIA GPU suitable for CUDA 12.',
            )
          : copy(
              '未检测到驱动就绪的 Turing 或更新显卡。',
              'No driver-ready NVIDIA Turing or newer GPU was detected.',
            ),
        copy('CUDA 和 cuDNN 随此环境安装。', 'This runtime installs CUDA and cuDNN libraries.'),
        desktopX64,
      ),
    ],
  };
}
