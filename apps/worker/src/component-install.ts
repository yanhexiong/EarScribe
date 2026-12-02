import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';
import { extensionsDirectory, findExecutable } from '@listening/platform';
import {
  ensureEnglishCtcModel,
  acceleratorCtcModel,
  englishCtcModelPath,
  resolveEnglishCtcModel,
} from '@listening/materials';
import {
  componentRequired,
  componentRoot,
  ensureYtDlp,
  createDownloadFetch,
  localSpeechConfiguration,
  installedRuntimePath,
  resolveLocalInferenceEnvironmentPath,
  readLocalModelSource,
  managedComponentPath,
  readComponentSettings,
  MEDIA_TOOLS,
  pdfExportAvailable,
  pdfComponentDirectory,
  projectRoot,
  publishComponent,
  readNetworkProxySettings,
  resolveLocalOcrPython,
  resolveMediaTool,
  runTool,
  subtitleModelInstallDirectory,
  withLocalInferenceSlot,
  ytDlpEnvironment,
} from '@listening/runtime';
import { z } from 'zod';
import { jobAbortScope } from './job-abort-scope.js';
import type { JobContext } from './job-context.js';
import { runInstallCommand } from './local-runtime-install.js';
import { extractFfmpeg } from './ffmpeg-download.js';
import { prefetchSubtitleOcrModels } from './subtitle-ocr-download.js';

const npmUrl = 'https://registry.npmjs.org/npm/-/npm-11.6.2.tgz';
const npmIntegrity =
  '7iKzNfy8lWYs3zq4oFPa8EXZz5xt9gQNKJZau3B1ErLBb6bF7sBJ00x09485DOvRT2l5Gerbl3VlZNT57MxJVA==';
const espeakPackage = 'espeak-ng-emscripten-20260722';
const espeakUrl = `https://huggingface.co/echogarden/echogarden-packages/resolve/1550e19bb8e1d08719667154bff1115e7316313b/${espeakPackage}.tar.gz`;

export async function installComponent(context: JobContext) {
  const { runtime, job } = context;
  const { componentId } = z
    .object({
      componentId: z.enum(['ffmpeg', 'yt-dlp', 'english-ctc', 'echogarden', 'pdf-export', 'subtitle-ocr']),
    })
    .parse(job.input);
  const scope = jobAbortScope(runtime, job);
  const network = createDownloadFetch(readNetworkProxySettings(runtime.dir));
  const downloadFetch = network.fetch;
  const progress: JobContext['progress'] = (...args) => context.progress(...args);
  try {
    if (componentId === 'ffmpeg') {
      await installMedia(runtime.dir, downloadFetch, scope.signal, progress);
    } else if (componentId === 'yt-dlp') {
      await ensureYtDlp(runtime.dir, {
        fetcher: downloadFetch,
        signal: scope.signal,
        onDownload: (filename, completedUnits, totalUnits) => progress('component-download', '下载组件', {
          detail: filename,
          unit: 'bytes',
          completedUnits,
          totalUnits,
        }),
      });
    } else if (componentId === 'english-ctc') {
      const selected = resolveEnglishCtcModel({ currentOnly: true });
      if (
        selected.prepareFromPublicFp32 &&
        !process.env.LISTENING_CTC_PYTHON &&
        !(await localSpeechConfiguration(scope.signal)).configured
      )
        componentRequired('local-runtime', '本地语音与字幕推理环境', '安装');
      if (process.env.LISTENING_DESKTOP === '1')
        await managedComponentPath(runtime.dir, englishCtcModelPath(selected));
      const report = (label: string, completed?: number, total?: number) =>
        progress('ctc-download', label, {
          ...(completed !== undefined ? { completedUnits: completed, unit: 'bytes' } : {}),
          ...(total ? { totalUnits: total } : {}),
        });
      const modelSource = await readLocalModelSource(runtime.dir);
      const modelUrl = new URL(acceleratorCtcModel.modelUrl);
      const downloadOptions = {
        ...acceleratorCtcModel,
        modelUrl: modelSource + modelUrl.pathname,
        fetch: downloadFetch,
      };
      let quantizeSourcePath: string | undefined;
      if (
        selected.prepareFromPublicFp32 &&
        ['openvino', 'directml', 'cuda'].some((id) =>
          installedRuntimePath(id as 'openvino' | 'directml' | 'cuda'),
        )
      ) {
        await managedComponentPath(runtime.dir, englishCtcModelPath(downloadOptions));
        quantizeSourcePath = await ensureEnglishCtcModel(downloadOptions, scope.signal, report);
      }
      const quantizer = join(resolveLocalInferenceEnvironmentPath(), 'ctc-quantizer');
      const isolatedQuantizer = await access(quantizer).then(
        () => true,
        () => false,
      );
      await ensureEnglishCtcModel(
        {
          ...selected,
          ...(selected.prepareFromPublicFp32 && !selected.modelUrl
            ? { modelUrl: downloadOptions.modelUrl }
            : {}),
          fetch: downloadFetch,
          quantizePython: process.env.LISTENING_CTC_PYTHON || resolveLocalOcrPython(),
          quantizeScript: join(projectRoot(), 'scripts', 'quantize-english-ctc.py'),
          quantizeEnvironment:
            !process.env.LISTENING_CTC_PYTHON && isolatedQuantizer
              ? { PYTHONPATH: quantizer }
              : undefined,
          quantizeSourcePath,
        },
        scope.signal,
        report,
      );
    } else if (componentId === 'echogarden') {
      await installEchogarden(runtime.dir, downloadFetch, scope.signal, progress);
    } else if (componentId === 'subtitle-ocr') {
      await withLocalInferenceSlot(runtime, job, scope.signal, async (signal) => {
        if (!(await localSpeechConfiguration(signal)).configured)
          componentRequired('local-runtime', '本地语音与字幕推理环境', '安装');
        const directory = await managedComponentPath(runtime.dir, subtitleModelInstallDirectory());
        await mkdir(directory, { recursive: true, mode: 0o700 });
        progress('subtitle-models', '下载并校验字幕 OCR 模型');
        try {
          await prefetchSubtitleOcrModels(runtime.dir, directory, downloadFetch, signal, progress);
          progress('subtitle-models', '验证字幕 OCR 模型');
          await runInstallCommand(
            resolveLocalOcrPython(),
            [join(projectRoot(), 'scripts/subtitle-ocr.py'), '--prepare-models'],
            signal,
            {
              ...ytDlpEnvironment(runtime.dir),
              PYTHONDONTWRITEBYTECODE: '1',
              LISTENING_OCR_MODEL_DIR: directory,
              LISTENING_OCR_VERIFY_ONLY: '1',
            },
          );
        } catch (error) {
          signal.throwIfAborted();
          throw new Error('字幕 OCR 模型准备失败，请检查运行环境与网络代理后重试。', {
            cause: error,
          });
        }
        signal.throwIfAborted();
        await writeFile(join(directory, '.ready'), 'ready\n');
      });
    } else {
      progress('pdf-runtime', '安装 PDF 讲义导出依赖');
      try {
        if (process.env.LISTENING_DESKTOP === '1')
          await managedComponentPath(runtime.dir, join(pdfComponentDirectory(true), '.runtime'));
        await runInstallCommand(
          process.execPath,
          [join(projectRoot(), 'scripts/setup-export-documents.mjs')],
          scope.signal,
          ytDlpEnvironment(runtime.dir),
        );
      } catch (error) {
        scope.signal.throwIfAborted();
        throw new Error(
          '无法安装 PDF 导出环境。请检查 uv 或 Python 3.10 以上版本、软件源与网络代理。',
          { cause: error },
        );
      }
      if (!(await pdfExportAvailable(scope.signal))) throw new Error('PDF 导出依赖校验失败。');
    }
    return { componentId, installed: true };
  } finally {
    scope.close();
    await network.close();
  }
}

async function withStage(
  dataDir: string,
  id: string,
  install: (work: string, stage: string) => Promise<void>,
) {
  const root = await componentRoot(dataDir);
  const target = await managedComponentPath(dataDir, join(extensionsDirectory(), id));
  const work = await mkdtemp(join(root, `.${id}-install-`));
  try {
    const stage = join(work, 'component');
    await mkdir(stage);
    await install(work, stage);
    await publishComponent(root, stage, target);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function download(
  url: string,
  path: string,
  request: typeof fetch,
  signal: AbortSignal,
  progress: JobContext['progress'],
  maxBytes: number,
  checksum?: { algorithm: string; value: string; encoding: 'base64' | 'hex' },
) {
  const source = new URL(url);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(source.hostname);
  if (
    (source.protocol !== 'https:' && !(loopback && source.protocol === 'http:')) ||
    source.username ||
    source.password
  )
    throw new Error('组件下载地址必须为 HTTPS 或本机测试地址。');
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)]);
  const response = await request(source, { signal: timeout });
  const total = Number(response.headers.get('content-length'));
  if (!response.ok || !response.body || total > maxBytes) {
    await response.body?.cancel();
    throw new Error(`组件下载失败（HTTP ${response.status}），请检查软件源与网络代理。`);
  }
  let received = 0;
  let updated = 0;
  const hash = checksum ? createHash(checksum.algorithm) : null;
  const report = () =>
    progress('component-download', '下载组件', {
      completedUnits: received,
      ...(total > 0 ? { totalUnits: total } : {}),
      unit: 'bytes',
    });
  report();
  await pipeline(
    Readable.fromWeb(response.body as ReadableStream<Uint8Array>),
    new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        if (received > maxBytes) return callback(new Error('组件下载超过允许的大小。'));
        hash?.update(chunk);
        if (Date.now() - updated > 250) {
          updated = Date.now();
          try {
            report();
          } catch (error) {
            return callback(error as Error);
          }
        }
        callback(null, chunk);
      },
    }),
    createWriteStream(path, { flags: 'wx', mode: 0o600 }),
    { signal: timeout },
  );
  report();
  if (hash && checksum && hash.digest(checksum.encoding) !== checksum.value)
    throw new Error('组件文件校验失败，请重试。');
}

async function installMedia(
  dir: string,
  request: typeof fetch,
  signal: AbortSignal,
  progress: JobContext['progress'],
) {
  if (MEDIA_TOOLS.every((tool) => resolveMediaTool(tool, dir))) return;
  const override = process.env.LISTENING_FFMPEG_DOWNLOAD_URL?.trim();
  const selected = override || readComponentSettings(dir).ffmpegSource;
  const windowsX64 = process.platform === 'win32' && process.arch === 'x64';
  if (!override && !windowsX64 && ['auto', 'npmmirror', 'gyan'].includes(selected))
    throw new Error('请从系统包管理器安装 FFmpeg / FFprobe，或配置对应平台的组件镜像。');
  const sources = selected === 'auto' ? ['npmmirror', 'gyan'] : [selected];
  const failures: Error[] = [];
  for (const source of sources) {
    try {
      await withStage(dir, 'ffmpeg', (_work, stage) =>
        extractFfmpeg(dir, source, stage, request, signal, progress),
      );
      return;
    } catch (error) {
      signal.throwIfAborted();
      const label = source === 'npmmirror' || source === 'gyan' ? source : 'Custom HTTPS';
      failures.push(new Error(label, { cause: error }));
      if (sources.length > 1 && source === 'npmmirror')
        progress('component-source-fallback', '切换 FFmpeg 下载源', {
          detail: 'npmmirror → gyan.dev',
        });
    }
  }
  throw new Error('FFmpeg 下载或校验失败，请检查下载源与网络代理后重试。', {
    cause: new AggregateError(failures),
  });
}

async function installEchogarden(
  dir: string,
  request: typeof fetch,
  signal: AbortSignal,
  progress: JobContext['progress'],
) {
  const tar = findExecutable('tar', [], {
    allowedExtensions: process.platform === 'win32' ? ['.exe'] : [''],
  });
  if (!tar) throw new Error('需要系统 tar 工具安装 DTW 备用对齐组件。');
  if (!resolveMediaTool('ffmpeg', dir)) componentRequired('ffmpeg', '媒体处理工具（FFmpeg）');
  await withStage(dir, 'echogarden', async (work, stage) => {
    const npm = join(work, 'npm.tgz');
    await download(npmUrl, npm, request, signal, progress, 16 * 1024 ** 2, {
      algorithm: 'sha512',
      value: npmIntegrity,
      encoding: 'base64',
    });
    const tools = join(work, 'tools');
    await mkdir(tools);
    await runTool(tar, ['-xf', npm, '-C', tools], 30000, signal);
    await writeFile(
      join(stage, 'package.json'),
      '{"name":"listening-dtw","private":true,"dependencies":{"echogarden":"3.4.0"}}',
    );
    progress('dtw-runtime', '安装 DTW 备用对齐依赖');
    const environment = ytDlpEnvironment(dir);
    try {
      await runInstallCommand(
        process.execPath,
        [
          join(tools, 'package/bin/npm-cli.js'),
          'install',
          '--prefix',
          stage,
          '--cache',
          join(work, 'npm-cache'),
          '--registry',
          'https://registry.npmjs.org/',
          '--ignore-scripts',
          '--omit=dev',
          '--no-audit',
          '--no-fund',
        ],
        signal,
        environment,
      );
      const archive = join(work, 'espeak.tar.gz');
      await download(espeakUrl, archive, request, signal, progress, 32 * 1024 ** 2, {
        algorithm: 'sha256',
        encoding: 'hex',
        value: '7ed410082ce795097fc64ad46946fa26747fc1966fd5ba43117ba5b533a3a4ec',
      });
      const assetHome = join(stage, 'home');
      const packages =
        process.platform === 'win32'
          ? join(assetHome, 'AppData/Local/echogarden/packages')
          : process.platform === 'darwin'
            ? join(assetHome, 'Library/Application Support/echogarden/packages')
            : join(assetHome, '.local/share/echogarden/packages');
      await mkdir(packages, { recursive: true });
      await runTool(tar, ['-xf', archive, '-C', packages], 30000, signal);
      await access(join(packages, espeakPackage, 'espeak-ng.js'));
      await writeFile(join(stage, 'installed.json'), '{"version":"3.4.0"}');
      signal.throwIfAborted();
    } catch (error) {
      signal.throwIfAborted();
      throw new Error('无法安装 DTW 备用对齐组件，请检查网络代理后重试。', { cause: error });
    }
  });
}
