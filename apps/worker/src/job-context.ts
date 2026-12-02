import {
  type MaterialProcessingOptions,
  type TaskProgressStepStatus,
  type TaskProgressStepUnit,
  type TextProcessingConfig,
  type TaskProgressStep,
} from '@listening/contracts';
import {
  materialProcessingOptionsSchema,
  readTextProcessingConfig,
  resolveMaterialProcessingOptions,
  configuredTextParser,
  type Runtime,
  type Job,
} from '@listening/runtime';
import type { TextParserPort } from '@listening/materials';
import type { WorkerAdapters } from './worker-adapters.js';

export interface AuthoringProgress {
  (
    key: string,
    label: string,
    detail?: string,
    done?: number,
    total?: number,
    unitLabel?: string,
    unit?: TaskProgressStepUnit,
  ): void;
}

export interface JobContext {
  readonly runtime: Runtime;
  readonly adapters: WorkerAdapters;
  readonly job: Job;
  readonly stopRequested: boolean;
  textProcessingConfig(): TextProcessingConfig;
  ingestionParser(): TextParserPort;
  materialProcessingOptions(): MaterialProcessingOptions;
  materialProcessingConfig(): TextProcessingConfig;
  authoringProgress(): AuthoringProgress;
  checkpoint(key: string, value: unknown): void;
  progress(key: string, label: string, patch?: Partial<TaskProgressStep>): void;
  finishStep(
    key: string,
    detail?: string,
    status?: Exclude<TaskProgressStepStatus, 'running'>,
  ): void;
  finishCurrentProgress(status: Exclude<TaskProgressStepStatus, 'running'>, detail?: string): void;
  external<T>(step: string, operation: () => Promise<T>): Promise<T>;
  onSuccess(callback: () => void): void;
}

export interface JobContextOperations {
  stopRequested(): boolean;
  checkpoint(key: string, value: unknown): void;
  progress(key: string, label: string, patch?: Partial<TaskProgressStep>): void;
  finishStep(
    key: string,
    detail?: string,
    status?: Exclude<TaskProgressStepStatus, 'running'>,
  ): void;
  finishCurrentProgress(status: Exclude<TaskProgressStepStatus, 'running'>, detail?: string): void;
  external<T>(step: string, operation: () => Promise<T>): Promise<T>;
  onSuccess(callback: () => void): void;
}

/** Shared task services; configuration and callbacks are only built when a handler asks for them. */
export function createJobContext(
  runtime: Runtime,
  adapters: WorkerAdapters,
  job: Job,
  operations: JobContextOperations,
): JobContext {
  let processingConfig: TextProcessingConfig | undefined;
  let parser: TextParserPort | undefined;
  let materialOptions: MaterialProcessingOptions | undefined;
  let authoringCallback: AuthoringProgress | undefined;

  const context: JobContext = {
    runtime,
    adapters,
    job,
    get stopRequested() {
      return operations.stopRequested();
    },
    textProcessingConfig() {
      if (processingConfig) return processingConfig;
      const saved = job.checkpoints.textProcessingConfig;
      processingConfig = saved
        ? (saved as TextProcessingConfig)
        : readTextProcessingConfig(runtime);
      if (!saved) operations.checkpoint('textProcessingConfig', processingConfig);
      return processingConfig;
    },
    ingestionParser() {
      if (!parser)
        parser = configuredTextParser(runtime, adapters.parser, context.textProcessingConfig());
      return parser;
    },
    materialProcessingOptions() {
      if (materialOptions) return materialOptions;
      const saved = job.checkpoints.materialProcessingOptions;
      materialOptions = saved
        ? materialProcessingOptionsSchema.parse(saved)
        : resolveMaterialProcessingOptions(
            runtime,
            typeof job.input.materialRevisionId === 'string'
              ? job.input.materialRevisionId
              : undefined,
            job.input.processingOptions === undefined
              ? undefined
              : materialProcessingOptionsSchema.parse(job.input.processingOptions),
            context.textProcessingConfig(),
          );
      if (!saved) operations.checkpoint('materialProcessingOptions', materialOptions);
      return materialOptions;
    },
    materialProcessingConfig() {
      return { ...context.textProcessingConfig(), ...context.materialProcessingOptions() };
    },
    authoringProgress() {
      if (!authoringCallback) {
        authoringCallback = (key, label, detail, done, total, unitLabel, unit = 'count') => {
          if (job.progress?.currentStepKey !== key) operations.finishCurrentProgress('completed');
          operations.progress(key, label, {
            detail,
            ...(done !== undefined
              ? {
                  completedUnits: done,
                  totalUnits: total,
                  unit,
                  ...(unit === 'count' ? { unitLabel: unitLabel ?? '帧' } : {}),
                }
              : {}),
          });
        };
      }
      return authoringCallback;
    },
    checkpoint: operations.checkpoint,
    progress: operations.progress,
    finishStep: operations.finishStep,
    finishCurrentProgress: operations.finishCurrentProgress,
    external: operations.external,
    onSuccess: operations.onSuccess,
  };

  return context;
}
