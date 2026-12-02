import type { JobContext } from '../job-context.js';
import { runAudioRegionAnalysis } from '../audio-analysis.js';
import { alignmentJobOutput } from './alignment-job-output.js';
import { runAlignmentStage } from './align-generation.js';
import { runClozeStage } from './generate-clozes.js';
import { validateGeneration } from './validate-generation.js';
import { readClozeLearningLevel } from '@listening/runtime';
import { automaticClozeLevelSnapshot } from './automatic-cloze-level.js';

export async function runGenerationJob(context: JobContext): Promise<unknown> {
  const { job } = context;
  if (job.type === 'generate' && job.input.transcribe === true)
    throw new Error('请先在第一阶段转写音频并完成校对，再生成挖空。');
  if (job.checkpoints.generatedOutput) return job.checkpoints.generatedOutput;

  const automaticLevel = automaticClozeLevelSnapshot(
    job,
    () => {
      const material = context.runtime.app.getMaterialDetail(String(job.input.materialId)).material;
      return readClozeLearningLevel(context.runtime, material.learnerId);
    },
    context.checkpoint,
  );

  const baseProcessingConfig = context.textProcessingConfig();
  const savedProcessingOptions =
    job.type === 'align' || job.input.transcribe === true
      ? context.materialProcessingOptions()
      : undefined;
  const generation = await validateGeneration({
    runtime: context.runtime,
    adapters: context.adapters,
    job,
    baseProcessingConfig,
    savedProcessingOptions,
    operations: {
      checkpoint: context.checkpoint,
      progress: context.progress,
      finishStep: context.finishStep,
      external: context.external,
      runAudioRegionAnalysis: (media, config, mode) =>
        runAudioRegionAnalysis(context, media, config, mode),
    },
  });
  const prepared = await runAlignmentStage(generation);
  if (job.type === 'align') return alignmentJobOutput(prepared);
  return runClozeStage(prepared, automaticLevel);
}
