import type { SubtitleOcrTaskInput } from '@listening/contracts';
import {
  materialRevision,
  subtitleTaskSchema,
  videoSourceView,
  type Job,
  type Runtime,
} from '@listening/runtime';

export interface PreparedSubtitleOcrSource {
  input: SubtitleOcrTaskInput;
  material: ReturnType<Runtime['app']['getMaterialDetail']>['material'];
  base: ReturnType<typeof materialRevision> | null;
  initialVersion: number | undefined;
  initialCurrent: string | null;
  start: number;
  end: number;
}

export function prepareSubtitleOcrSource(runtime: Runtime, job: Job): PreparedSubtitleOcrSource {
  const input = subtitleTaskSchema.parse(job.input);
  const material = runtime.app.getMaterialDetail(input.materialId).material;
  const view = videoSourceView(runtime, input.materialId);
  if (view.status !== 'ready') throw new Error('请先下载或上传视频画面');
  const base = input.baseRevisionId
    ? materialRevision(runtime, material.id, input.baseRevisionId)
    : null;
  const initialVersion = base?.revision?.version;
  const initialCurrent = material.currentRevisionId;
  const start = input.rangeStartMs ?? 0;
  const end = input.rangeEndMs ?? Math.min(view.durationMs!, material.durationMs!);
  if (end > view.durationMs! || end > material.durationMs! || start >= end)
    throw new Error('识别范围超出音视频时长');

  return { input, material, base, initialVersion, initialCurrent, start, end };
}
