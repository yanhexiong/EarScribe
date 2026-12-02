import {
  LOCAL_SPEECH_MODEL_IDS,
  type ComponentId,
  type ComponentView,
  type ImportCapabilityDependency,
  type ImportCapabilityId,
  type ImportCapabilityView,
} from '@listening/contracts';
import { componentViews } from './components.js';
import { runTool } from './media.js';
import { readModelSettings } from './model-settings.js';
import type { Runtime } from './runtime.js';

export function describeImportCapabilities(
  components: ComponentView[],
  documentOcrConfigured: boolean,
  ctcExternalRuntime = false,
): ImportCapabilityView[] {
  const viewById = new Map(components.map((view) => [view.id, view]));
  const component = (id: ComponentId, title: string): ImportCapabilityDependency => {
    const view = viewById.get(id);
    return {
      id,
      title,
      componentId: id,
      jobId: view?.jobId ?? null,
      downloadBytes: view?.downloadBytes ?? null,
      ...(view?.installNotice ? { installNotice: view.installNotice } : {}),
      status: view && view.source !== 'missing' ? 'ready' : view?.jobId ? 'installing' : 'missing',
    };
  };
  const make = (
    id: ImportCapabilityId,
    title: string,
    dependencies: ImportCapabilityDependency[],
    settingsPath = '/settings#components',
    optional: string[] = [],
  ): ImportCapabilityView => {
    const required = dependencies.filter((dependency) => !optional.includes(dependency.id));
    const status =
      required.find(({ status }) => status === 'configuration_required')?.status ??
      required.find(({ status }) => status === 'installing')?.status ??
      required.find(({ status }) => status === 'missing')?.status ??
      'ready';
    return { id, title, dependencies, settingsPath, status };
  };
  const media = component('ffmpeg', 'FFmpeg / FFprobe');
  const runtime = component('local-runtime', '本地推理环境');
  const subtitleOcr = component('subtitle-ocr', '字幕 OCR 模型');
  const models = LOCAL_SPEECH_MODEL_IDS.map((id) => component(id, id));
  const preferredModel =
    models.find(({ status }) => status === 'ready') ??
    models.find(({ status }) => status === 'installing') ??
    models[0];
  return [
    make('video-import', '视频导入', [component('yt-dlp', 'yt-dlp'), media]),
    make('local-media', '本地媒体处理', [media]),
    make('subtitle-ocr', '本地画面字幕识别', [
      media,
      ...(subtitleOcr.status === 'ready' ? [] : [runtime]),
      subtitleOcr,
    ]),
    make(
      'local-asr',
      '本地音频转写',
      [media, runtime, ...models],
      undefined,
      models.filter((model) => model !== preferredModel).map(({ id }) => id),
    ),
    make('english-ctc', '英文 CTC 对齐', [
      media,
      ...(ctcExternalRuntime ? [] : [runtime]),
      component('english-ctc', '英文 CTC 模型'),
    ]),
    make('document-extraction', 'PDF / EPUB 原文提取', [
      { id: 'builtin-document', title: '内置 PDF 文本层与 EPUB 解析器', status: 'ready' },
    ]),
    make(
      'document-ocr',
      '文档 OCR',
      [
        {
          id: 'mineru',
          title: 'MinerU 文档解析',
          status: documentOcrConfigured ? 'ready' : 'configuration_required',
        },
      ],
      '/settings#mineru',
    ),
    make('document-export', '文档导出', [component('pdf-export', 'PDF 导出组件')]),
  ];
}

export async function importCapabilityViews(runtime: Runtime, signal?: AbortSignal) {
  const ctcPython = process.env.LISTENING_CTC_PYTHON?.trim();
  const [components, ctcExternalRuntime] = await Promise.all([
    componentViews(runtime, false, signal),
    ctcPython
      ? runTool(
          ctcPython,
          ['-c', 'import numpy, onnxruntime, soundfile, num2words'],
          5000,
          signal,
        ).then(
          () => true,
          () => {
            signal?.throwIfAborted();
            return false;
          },
        )
      : false,
  ]);
  const parser = readModelSettings(runtime.dir).documentParser;
  return describeImportCapabilities(
    components,
    Boolean(parser.apiKey.trim() && parser.model.trim() && parser.baseURL.trim()),
    ctcExternalRuntime,
  );
}
