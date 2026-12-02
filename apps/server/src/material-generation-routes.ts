import { clozeStageIssues } from '@listening/contracts';
import {
  featureModelStatus,
  resolveMaterialProcessingOptions,
  revisionMetadata,
  componentRequired,
  hasLocalAlignment,
  mediaTool,
} from '@listening/runtime';
import type { RouteRegistrar } from './route-adapter.js';
import { body, failure, params } from './server-route-input.js';
import type { ServerContext } from './server-context.js';
import { validateTranscriptionRequest } from './transcription-request.js';
import * as v from './validation.js';

export function registerMaterialGenerationRoutes(
  route: RouteRegistrar,
  context: ServerContext,
): void {
  const { app, dir, jobs, store } = context.runtime;
  route('POST', '/materials/:id/generate', (request) => {
    const detail = app.getMaterialDetail(params(request).id);
    const input = v.generate.parse(body(request));
    if (input.transcribe) failure(400, '请先在第一阶段转写音频并完成校对，再生成挖空。');
    if (input.processingOptions && !input.transcribe)
      failure(400, '挖空只使用已校对文稿，文稿处理请在第一阶段进行。');
    const revision = input.materialRevisionId
      ? revisionMetadata(context.runtime, input.materialRevisionId)
      : detail.revision;
    if (input.materialRevisionId && (!revision || revision.materialId !== detail.material.id))
      failure(400, '文本版本不存在或不属于此材料');
    if (!revision && !input.transcribe) failure(400, '请先添加原文，或先转写音频获得文字');
    if (!input.transcribe && revision) {
      const revisionSegments = store
        .read({ aggregate: 'revision', id: revision.id })
        .segments.filter((segment) => segment.revisionId === revision.id)
        .sort((left, right) => left.ordinal - right.ordinal);
      const readinessIssues = clozeStageIssues(detail.material, revision ?? null, revisionSegments);
      if (readinessIssues.length)
        failure(400, [...new Set(readinessIssues.map((issue) => issue.message))].join(' '));
    }
    const clozeModel = featureModelStatus(dir, 'cloze');
    const speechModel = featureModelStatus(dir, 'speech');
    if (input.useAI && !clozeModel.configured)
      failure(400, clozeModel.reason ?? 'AI 挖空未配置，请在设置中分配模型');
    if (input.transcribe && !speechModel.configured) failure(400, '请先配置语音转写服务');
    const job = jobs.enqueue('generate', {
      ...input,
      ...(input.transcribe || input.processingOptions
        ? {
            processingOptions: resolveMaterialProcessingOptions(
              context.runtime,
              revision?.id ?? detail.revision?.id,
              input.processingOptions,
            ),
          }
        : {}),
      materialId: params(request).id,
      materialRevisionId: input.materialRevisionId ?? detail.revision?.id,
    });
    return { jobId: job.id };
  });
  for (const operation of ['align', 'process'] as const)
    route('POST', '/materials/:id/' + operation, (request) => {
      const detail = app.getMaterialDetail(params(request).id);
      const input = v.alignment.parse(body(request));
      if (operation === 'align')
        validateTranscriptionRequest(context.runtime, detail.material, input);
      if (operation === 'align' && context.runtime.desktop && detail.material.mediaId) {
        mediaTool('ffmpeg', dir);
        if (!input.transcribe && !hasLocalAlignment(dir))
          componentRequired('english-ctc', '英文 CTC 或 DTW 对齐组件');
      }
      if (operation === 'process' && input.transcribe)
        failure(400, '文字清洗不调用转写服务，请使用音频对齐任务');
      const revisionId = input.materialRevisionId ?? detail.revision?.id;
      const revision = revisionId ? revisionMetadata(context.runtime, revisionId) : undefined;
      if (revisionId && (!revision || revision.materialId !== detail.material.id))
        failure(400, '文本版本不存在或不属于此材料');
      if (operation === 'process' && !revision)
        failure(400, '请先添加原文或转写音频，再按规则清洗');
      if (input.exerciseVersionId) {
        const exercise = store
          .read({ aggregate: 'exercise', id: input.exerciseVersionId })
          .exerciseVersions.find((item) => item.id === input.exerciseVersionId);
        if (!exercise || exercise.materialRevisionId !== revisionId)
          failure(400, '练习草稿与待对齐原文版本不一致');
        if (exercise!.version !== input.exerciseExpectedVersion)
          failure(409, '练习草稿已更新，请刷新后再对齐');
        if (!['draft', 'needs_review'].includes(exercise!.status))
          failure(400, '已发布练习不可直接改动，请先创建编辑草稿');
      }
      const job = jobs.enqueue(operation === 'align' ? 'align' : 'process_text', {
        ...input,
        processingOptions: resolveMaterialProcessingOptions(
          context.runtime,
          revisionId,
          input.processingOptions,
        ),
        materialId: params(request).id,
        materialRevisionId: revisionId,
      });
      return { jobId: job.id };
    });
}
