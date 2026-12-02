import type { TranscribeExcerptTaskInput } from '@listening/contracts';
import { configuredTaskDiagnosticSanitizer, type Job, type Runtime } from '@listening/runtime';
import type { RouteRegistrar as Route } from './route-adapter.js';
import {
  assertUserCanStopTask,
  idParams,
  objectBody,
  TaskRouteFailure,
  validateCompleteInput,
  validateInputPatch,
  validateTranscribeExcerptInput,
} from './task-input-validation.js';
import { z } from 'zod';
import {
  publicTask as serializeTask,
  publicTaskSummary,
  VISIBLE_CHECKPOINTS,
} from './task-public.js';

export interface TaskRouteOptions {
  onDelete?: (job: Job) => Promise<void>;
}

function normalizeOperationError(error: unknown): never {
  const message = error instanceof Error ? error.message : '任务操作失败';
  if (error instanceof TaskRouteFailure) throw error;
  if (message === '任务不存在') throw new TaskRouteFailure(message, 'not_found');
  if (message.includes('参数已被其他操作修改')) throw new TaskRouteFailure(message, 'conflict');
  if (message.includes('不能') || message.includes('当前不能') || message.includes('已完成'))
    throw new TaskRouteFailure(message, 'invalid_transition');
  throw new TaskRouteFailure(message, 'validation_error');
}

export function registerTaskRoutes(
  route: Route,
  runtime: Runtime,
  options: TaskRouteOptions = {},
): void {
  const queue = runtime.jobs;
  const sanitize = () => configuredTaskDiagnosticSanitizer(runtime.dir);
  const publicTask = (job: Job) => serializeTask(job, sanitize());
  const task = (id: string) =>
    publicTask(
      queue.getWithCheckpoints(id, VISIBLE_CHECKPOINTS) ??
        (() => {
          throw new TaskRouteFailure('任务不存在', 'not_found');
        })(),
    );
  const perform = <T>(operation: () => T): T => {
    try {
      return operation();
    } catch (error) {
      return normalizeOperationError(error);
    }
  };

  route('POST', '/materials/:id/transcription-preview', (request) => {
    const materialId = idParams(request).id;
    const body = objectBody.parse(request.body ?? {});
    const input = perform(() => validateTranscribeExcerptInput(runtime, { ...body, materialId }));
    return { jobId: queue.enqueueTranscribeExcerpt(input as TranscribeExcerptTaskInput).id };
  });

  route('GET', '/jobs', () => {
    const scrub = sanitize();
    return queue.listSummaries().map((job) => publicTaskSummary(job, scrub));
  });
  route('GET', '/jobs/:id', (request) => {
    const id = idParams(request).id;
    const query = z
      .object({ view: z.enum(['summary']).optional() })
      .passthrough()
      .parse(request.query);
    if (query.view === 'summary')
      return publicTaskSummary(
        queue.getSummary(id) ??
          (() => {
            throw new TaskRouteFailure('任务不存在', 'not_found');
          })(),
        sanitize(),
      );
    return task(id);
  });

  route('POST', '/jobs', (request) => {
    const body = z
      .object({
        type: z.enum(['url_import', 'source_refresh', 'source_import']),
        input: objectBody.default({}),
        start: z.boolean().default(false),
      })
      .strict()
      .parse(request.body ?? {});
    const input = validateCompleteInput(runtime, body.type, body.input);
    const job = body.start ? queue.enqueue(body.type, input) : queue.createDraft(body.type, input);
    return { jobId: job.id, task: publicTask(job) };
  });

  route('POST', '/jobs/:id/start', (request) =>
    publicTask(
      perform(() => {
        const id = idParams(request).id;
        const current = queue.get(id);
        if (!current) throw new TaskRouteFailure('任务不存在', 'not_found');
        validateCompleteInput(runtime, current.type, current.input);
        return queue.start(id);
      }),
    ),
  );

  route('PUT', '/jobs/:id/input', (request) => {
    const body = z
      .object({ input: objectBody, expectedVersion: z.number().int().positive() })
      .strict()
      .parse(request.body ?? {});
    const id = idParams(request).id;
    const current = queue.get(id);
    if (!current) throw new TaskRouteFailure('任务不存在', 'not_found');
    const patch = validateInputPatch(runtime, current, body.input);
    return publicTask(perform(() => queue.updateInput(id, patch, body.expectedVersion)));
  });

  route('POST', '/jobs/:id/restart', (request) => {
    const body = z
      .object({
        input: objectBody.optional(),
        expectedVersion: z.number().int().positive().optional(),
      })
      .strict()
      .parse(request.body ?? {});
    const id = idParams(request).id;
    const current = queue.get(id);
    if (!current) throw new TaskRouteFailure('任务不存在', 'not_found');
    const input =
      body.input === undefined ? undefined : validateInputPatch(runtime, current, body.input);
    if (input === undefined) validateCompleteInput(runtime, current.type, current.input);
    if (input && body.expectedVersion === undefined)
      throw new TaskRouteFailure('修改参数并重启需要提供 expectedVersion', 'validation_error');
    return publicTask(
      perform(() => queue.restart(id, { input, expectedVersion: body.expectedVersion })),
    );
  });

  route('POST', '/jobs/:id/stop', (request) => {
    const id = idParams(request).id;
    assertUserCanStopTask(queue.getSummary(id)?.type);
    return publicTask(perform(() => queue.stop(id)));
  });
  route('POST', '/jobs/:id/retry', (request) =>
    publicTask(
      perform(() => {
        const current = queue.get(idParams(request).id);
        if (!current) throw new TaskRouteFailure('任务不存在', 'not_found');
        validateCompleteInput(runtime, current.type, current.input);
        return queue.retry(current.id);
      }),
    ),
  );
  route('POST', '/jobs/:id/cancel', (request) => {
    const id = idParams(request).id;
    assertUserCanStopTask(queue.getSummary(id)?.type);
    return publicTask(perform(() => queue.cancel(id)));
  });

  route('DELETE', '/jobs/:id', async (request) => {
    const id = idParams(request).id;
    assertUserCanStopTask(queue.getSummary(id)?.type);
    const removed = perform(() => queue.remove(id));
    await options.onDelete?.(removed);
    return { deleted: true };
  });
  route('DELETE', '/jobs/completed', async () => {
    const removed = runtime.store.transaction(() =>
      queue
        .listSummaries()
        .filter((job) => job.status === 'succeeded' && job.type !== 'derived_rebuild')
        .map((job) => queue.remove(job.id)),
    );
    await Promise.all(removed.map((job) => options.onDelete?.(job)));
    return { deleted: removed.length };
  });
}

export { publicTask, publicTaskSummary, VISIBLE_CHECKPOINTS } from './task-public.js';
