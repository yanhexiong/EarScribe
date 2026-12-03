import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { createRuntime, type Runtime } from '@listening/runtime';
import { runDerivedRebuildTask, type DerivedRebuildClock } from './derived-rebuild-task.js';
import { JobRunner } from './runner.js';

let runtime: Runtime | undefined;
let dir: string | undefined;
let externalWriter: ChildProcessWithoutNullStreams | undefined;
let probeDatabase: DatabaseSync | undefined;
afterEach(async () => {
  if (externalWriter && externalWriter.exitCode === null && externalWriter.signalCode === null) {
    externalWriter.kill('SIGTERM');
    await waitForExit(externalWriter);
  }
  externalWriter = undefined;
  probeDatabase?.close();
  probeDatabase = undefined;
  runtime?.store.close();
  runtime = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

it('yields a rebuild task to eligible local OCR and ASR jobs between batches', async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-derived-rebuild-worker-'));
  runtime = await createRuntime(dir);
  const localSpeech = runtime.jobs.enqueue('local_transcribe', {});
  const rebuild = runtime.jobs.listSummaries().find((task) => task.type === 'derived_rebuild');
  if (!rebuild) throw new Error('缺少派生数据重建任务');
  expect(rebuild.status).toBe('queued');

  await new JobRunner(runtime).runOnce();

  expect(runtime.jobs.get(localSpeech.id)?.status).toBe('queued');
  expect(runtime.jobs.get(rebuild.id)).toMatchObject({
    status: 'queued',
    stage: '等待本地识别任务',
  });
  expect(Date.parse(runtime.jobs.get(rebuild.id)?.nextRunAt ?? '')).toBeGreaterThan(Date.now());
});

it('yields after a committed batch when an ordinary user task is queued', async () => {
  await openFixture();
  createManyBlanks(runtime!, 50);
  const rebuild = findRebuildTask(runtime!);
  const runBatch = runtime!.derivedRegistry.runBatch.bind(runtime!.derivedRegistry);
  let queued = false;
  vi.spyOn(runtime!.derivedRegistry, 'runBatch').mockImplementation((db, limit) => {
    const progress = runBatch(db, limit);
    if (!queued) {
      runtime!.jobs.enqueue('url_import', { url: 'https://example.test/video' });
      queued = true;
    }
    return progress;
  });

  await new JobRunner(runtime!).runOnce();

  expect(derivedStatus(runtime!, 'target_evidence')).toMatchObject({
    state: 'rebuilding',
    processed: 25,
    total: 50,
  });
  expect(runtime!.jobs.get(rebuild.id)).toMatchObject({
    status: 'queued',
    stage: '等待其他处理任务',
  });
  const next = runtime!.jobs.claim();
  expect(next?.type).toBe('url_import');
  if (next) runtime!.jobs.cancel(next.id);
});

it('allows a separate database writer to enqueue during a rebuild', async () => {
  await openFixture();
  createManyBlanks(runtime!, 200);
  const rebuild = findRebuildTask(runtime!);
  const runBatch = runtime!.derivedRegistry.runBatch.bind(runtime!.derivedRegistry);
  const enqueuer = await startExternalEnqueuer(dir!);
  externalWriter = enqueuer.child;
  await enqueuer.ready;
  let enqueueRequested = false;
  vi.spyOn(runtime!.derivedRegistry, 'runBatch').mockImplementation((db, limit) => {
    const progress = runBatch(db, limit);
    if (!enqueueRequested) {
      enqueuer.enqueue();
      enqueueRequested = true;
    }
    return progress;
  });

  await new JobRunner(runtime!).runOnce();
  expect(enqueueRequested).toBe(true);
  const queued = await enqueuer.queued;
  expect(await waitForExit(enqueuer.child)).toBe(0);
  enqueuer.closeReader();
  externalWriter = undefined;

  const status = derivedStatus(runtime!, 'target_evidence');
  expect(status).toMatchObject({ state: 'rebuilding', total: 200 });
  expect(status.processed).toBeGreaterThan(0);
  expect(status.processed).toBeLessThan(200);
  expect(runtime!.jobs.get(rebuild.id)).toMatchObject({
    status: 'queued',
    stage: '等待其他处理任务',
  });
  expect(runtime!.jobs.get(queued.id)?.status).toBe('queued');
  // Process teardown may outlast the 300 ms yield. Exercise the claim inside that interval.
  const resumeAt = Date.parse(runtime!.jobs.get(rebuild.id)!.nextRunAt!);
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(resumeAt - 1);
  try {
    const next = runtime!.jobs.claim();
    expect(next?.id).toBe(queued.id);
    if (next) runtime!.jobs.cancel(next.id);
  } finally {
    vi.useRealTimers();
  }
});

it('offers the measured writer yield after releasing the batch transaction', async () => {
  await openFixture();
  createManyBlanks(runtime!, 60);
  const job = runtime!.jobs.claim();
  if (!job || job.type !== 'derived_rebuild') throw new Error('未领取派生数据重建任务');
  const runBatch = runtime!.derivedRegistry.runBatch.bind(runtime!.derivedRegistry);

  probeDatabase = new DatabaseSync(join(dir!, 'listening.sqlite'));
  probeDatabase.exec('CREATE TABLE round35_writer_probe (id INTEGER PRIMARY KEY)');
  const requestedYields: number[] = [];
  const reportsInsideTransaction: boolean[] = [];
  let clockNow = 0;
  vi.spyOn(runtime!.derivedRegistry, 'runBatch').mockImplementation((db, limit) => {
    clockNow += 40;
    return runBatch(db, limit);
  });
  const fakeClock: DerivedRebuildClock = {
    now: () => clockNow,
    async sleep(milliseconds) {
      requestedYields.push(milliseconds);
      probeDatabase!.exec('BEGIN IMMEDIATE');
      probeDatabase!.prepare('INSERT INTO round35_writer_probe DEFAULT VALUES').run();
      probeDatabase!.exec('COMMIT');
    },
  };

  const result = await runDerivedRebuildTask(
    runtime!,
    job,
    () => reportsInsideTransaction.push(runtime!.store.db.isTransaction),
    () => false,
    fakeClock,
  );

  expect(result).toEqual({ rebuilt: true });
  expect(requestedYields.length).toBeGreaterThan(0);
  expect(requestedYields.every((milliseconds) => milliseconds === 5)).toBe(true);
  expect(reportsInsideTransaction.length).toBeGreaterThan(0);
  expect(reportsInsideTransaction.every(Boolean)).toBe(true);
  expect(
    probeDatabase.prepare('SELECT count(*) AS count FROM round35_writer_probe').get(),
  ).toMatchObject({ count: requestedYields.length });
});

it('fails after a committed batch, resumes its cursor on retry, and counts writes during rebuilding once', async () => {
  await openFixture();
  const fixture = createManyBlanks(runtime!, 27);
  const session = runtime!.app.startSession(fixture.exerciseVersionId);
  for (let index = 0; index < 26; index += 1) submitWrongAnswer(fixture, session.session.id, index);

  const task = findRebuildTask(runtime!);
  const runBatch = runtime!.derivedRegistry.runBatch.bind(runtime!.derivedRegistry);
  let batchCalls = 0;
  const failingRun = vi
    .spyOn(runtime!.derivedRegistry, 'runBatch')
    .mockImplementation((db, limit) => {
      batchCalls += 1;
      if (batchCalls === 2) throw new Error('fixture batch failure');
      return runBatch(db, limit);
    });
  await new JobRunner(runtime!).runOnce();
  expect(failingRun).toHaveBeenCalledTimes(2);
  expect(runtime!.jobs.get(task.id)).toMatchObject({
    status: 'failed',
    error: 'fixture batch failure',
  });
  const interrupted = derivedStatus(runtime!, 'target_evidence');
  expect(interrupted).toMatchObject({ state: 'rebuilding', processed: 25, total: 27 });
  if (!interrupted.cursor) throw new Error('已提交批次没有保存游标');
  failingRun.mockRestore();

  runtime!.jobs.retry(task.id);
  let cursorAtResume: string | null | undefined;
  const resumeRun = vi
    .spyOn(runtime!.derivedRegistry, 'runBatch')
    .mockImplementation((db, limit) => {
      if (cursorAtResume === undefined) {
        cursorAtResume = runtime!.derivedRegistry
          .status(db)
          .find((status) => status.name === 'target_evidence')?.cursor;
        if (cursorAtResume === undefined) throw new Error('重试游标缺失');
      }
      return runBatch(db, limit);
    });
  const updateProgress = runtime!.jobs.updateProgress.bind(runtime!.jobs);
  let concurrentAttemptAdded = false;
  vi.spyOn(runtime!.jobs, 'updateProgress').mockImplementation((id, patch, runId) => {
    updateProgress(id, patch, runId);
    const history = derivedStatus(runtime!, 'history');
    const statistics = derivedStatus(runtime!, 'statistics');
    if (
      !concurrentAttemptAdded &&
      statistics.state === 'rebuilding' &&
      statistics.processed >= 25
    ) {
      submitWrongAnswer(fixture, session.session.id, 26, 'during-rebuild');
      concurrentAttemptAdded = true;
    }
    if (!concurrentAttemptAdded && history.state === 'rebuilding' && history.processed > 25) {
      submitWrongAnswer(fixture, session.session.id, 26, 'during-rebuild');
      concurrentAttemptAdded = true;
    }
  });
  await new JobRunner(runtime!).runOnce();

  expect(cursorAtResume).toBe(interrupted.cursor);
  expect(concurrentAttemptAdded).toBe(true);
  expect(runtime!.jobs.get(task.id)?.status).toBe('succeeded');
  expect(
    runtime!.store
      .readTransaction(() => runtime!.derivedRegistry.status(runtime!.store.db))
      .every((status) => status.state === 'ready'),
  ).toBe(true);
  expect(runtime!.app.getStats({ learnerId: 'local' }).wrongBlankCount).toBe(27);
  const groups = runtime!.app.getErrorGroups({ learnerId: 'local' });
  expect(groups.find((group) => group.kind === 'lexical_item')?.occurrenceCount).toBe(27);
  resumeRun.mockRestore();
});

it('keeps a committed cursor when cancelled and resumes it through the task retry action', async () => {
  await openFixture();
  createManyBlanks(runtime!, 27);
  const task = findRebuildTask(runtime!);
  const runBatch = runtime!.derivedRegistry.runBatch.bind(runtime!.derivedRegistry);
  let cancelled = false;
  vi.spyOn(runtime!.derivedRegistry, 'runBatch').mockImplementation((db, limit) => {
    const result = runBatch(db, limit);
    if (!cancelled) {
      runtime!.jobs.cancel(task.id);
      cancelled = true;
    }
    return result;
  });

  await new JobRunner(runtime!).runOnce();
  expect(runtime!.jobs.get(task.id)?.status).toBe('cancelled');
  const interrupted = derivedStatus(runtime!, 'target_evidence');
  expect(interrupted).toMatchObject({ state: 'rebuilding', processed: 25, total: 27 });
  if (!interrupted.cursor) throw new Error('取消后没有保存派生数据游标');

  runtime!.jobs.retry(task.id);
  await new JobRunner(runtime!).runOnce();
  expect(runtime!.jobs.get(task.id)?.status).toBe('succeeded');
  expect(
    runtime!.store
      .readTransaction(() => runtime!.derivedRegistry.status(runtime!.store.db))
      .every((status) => status.state === 'ready'),
  ).toBe(true);
  expect(
    runtime!.store.db.prepare('SELECT count(*) AS count FROM target_evidence').get()?.count,
  ).toBe(27);
});

it('saves a batch cursor on worker shutdown and resumes the same task after restart', async () => {
  await openFixture();
  createManyBlanks(runtime!, 27);
  const task = findRebuildTask(runtime!);
  const runner = new JobRunner(runtime!);
  const runBatch = runtime!.derivedRegistry.runBatch.bind(runtime!.derivedRegistry);
  let stopped = false;
  vi.spyOn(runtime!.derivedRegistry, 'runBatch').mockImplementation((db, limit) => {
    const result = runBatch(db, limit);
    if (!stopped) {
      runner.requestStop();
      stopped = true;
    }
    return result;
  });

  await runner.runOnce();
  expect(runtime!.jobs.get(task.id)).toMatchObject({
    status: 'queued',
    stage: '服务正在关闭，重建进度已保存',
  });
  const interrupted = derivedStatus(runtime!, 'target_evidence');
  expect(interrupted).toMatchObject({ state: 'rebuilding', processed: 25, total: 27 });
  if (!interrupted.cursor) throw new Error('关闭时没有保存派生数据游标');

  await new JobRunner(runtime!).runOnce();
  expect(runtime!.jobs.get(task.id)?.status).toBe('succeeded');
  expect(
    runtime!.store
      .readTransaction(() => runtime!.derivedRegistry.status(runtime!.store.db))
      .every((status) => status.state === 'ready'),
  ).toBe(true);
  expect(
    runtime!.store.db.prepare('SELECT count(*) AS count FROM target_evidence').get()?.count,
  ).toBe(27);
});

async function openFixture() {
  dir = await mkdtemp(join(tmpdir(), 'listening-derived-rebuild-worker-'));
  runtime = await createRuntime(dir);
}

function createManyBlanks(runtimeValue: Runtime, count: number) {
  const segmentsText = Array.from({ length: count }, () => 'word.');
  const correctedText = segmentsText.join('\n');
  const durationMs = count * 1000;
  runtimeValue.store.put('media', 'derived-rebuild-media', {
    id: 'derived-rebuild-media',
    filename: 'fixture.wav',
    originalName: 'fixture.wav',
    mimeType: 'audio/wav',
    durationMs,
    size: 1,
    sha256: 'a'.repeat(64),
    createdAt: new Date().toISOString(),
  });
  let offset = 0;
  const initialSegments = segmentsText.map((text, index) => {
    const start = offset;
    offset += text.length + 1;
    return {
      text,
      textStartOffset: start,
      textEndOffset: start + text.length,
      timeStartMs: index * 1000,
      timeEndMs: (index + 1) * 1000,
      alignmentStatus: 'manual' as const,
    };
  });
  const material = runtimeValue.app.createMaterial({
    title: 'Derived rebuild fixture',
    mediaId: 'derived-rebuild-media',
    durationMs,
    initialText: correctedText,
    initialSegments,
  });
  runtimeValue.app.publishRevision(material.revision!.id, material.revision!.version);
  const exercise = runtimeValue.app.createExerciseDraft({
    materialId: material.material.id,
    materialRevisionId: material.revision!.id,
    title: 'Derived rebuild fixture',
    segmentIds: material.segments.map((segment) => segment.id),
    blanks: material.segments.map((segment) => ({
      segmentId: segment.id,
      startOffset: 0,
      endOffset: 4,
      targetLemma: 'word',
      partOfSpeechHint: 'noun' as const,
    })),
  });
  const version = runtimeValue.app.publishExerciseVersion(
    exercise.exerciseVersion.id,
    exercise.exerciseVersion.version,
  );
  return {
    materialId: material.material.id,
    exerciseVersionId: version.id,
    segments: material.segments,
    blanks: exercise.blanks,
  };
}

function submitWrongAnswer(
  fixture: ReturnType<typeof createManyBlanks>,
  sessionId: string,
  index: number,
  suffix = String(index),
) {
  runtime!.app.submitAttempt({
    sessionId,
    segmentId: fixture.segments[index]!.id,
    submissionId: `derived-rebuild-${suffix}`,
    answersByBlank: { [fixture.blanks[index]!.id]: 'wrong' },
  });
}

function findRebuildTask(runtimeValue: Runtime) {
  const task = runtimeValue.jobs.listSummaries().find((entry) => entry.type === 'derived_rebuild');
  if (!task) throw new Error('缺少派生数据重建任务');
  return task;
}

function startExternalEnqueuer(directory: string) {
  const script = `
    import { createRuntime } from '@listening/runtime';
    import { createInterface } from 'node:readline';
    const runtime = await createRuntime(process.argv[1]);
    process.stdout.write('ready\\n');
    for await (const line of createInterface({ input: process.stdin })) {
      if (line !== 'enqueue') continue;
      const job = runtime.jobs.enqueue('url_import', { url: 'https://example.test/video' });
      process.stdout.write(JSON.stringify({ id: job.id }) + '\\n');
      break;
    }
    runtime.store.close();
  `;
  const child = spawn(
    process.execPath,
    ['--import', 'tsx/esm', '--input-type=module', '-e', script, directory],
    { cwd: process.cwd(), stdio: 'pipe' },
  );
  const lines = createInterface({ input: child.stdout });
  const iterator = lines[Symbol.asyncIterator]();
  let pendingLine = Promise.resolve();
  const readLine = () => {
    const line = pendingLine.then(() => readChildLine(iterator));
    pendingLine = line.then(
      () => undefined,
      () => undefined,
    );
    return line;
  };
  const ready = readLine().then((line) => {
    if (line !== 'ready') throw new Error(`外部 SQLite 写入进程未就绪：${line}`);
  });
  return {
    child,
    ready,
    queued: readLine().then((line) => {
      const parsed: unknown = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object')
        throw new Error(`外部 SQLite 写入进程没有返回任务 ID：${line}`);
      const id = Reflect.get(parsed, 'id');
      if (typeof id !== 'string') throw new Error(`外部 SQLite 写入进程没有返回任务 ID：${line}`);
      return { id };
    }),
    enqueue: () => child.stdin.end('enqueue\n'),
    closeReader: () => lines.close(),
  };
}

async function readChildLine(iterator: AsyncIterator<string>): Promise<string> {
  const result = await iterator.next();
  if (result.done) throw new Error('外部 SQLite 写入进程提前退出');
  return result.value;
}

function waitForExit(child: ChildProcessWithoutNullStreams): Promise<number | null> {
  if (child.exitCode !== null) return Promise.resolve(child.exitCode);
  if (child.signalCode !== null) return Promise.resolve(null);
  return new Promise((resolve) => child.once('exit', resolve));
}

function derivedStatus(runtimeValue: Runtime, name: string) {
  const status = runtimeValue.store.readTransaction(() =>
    runtimeValue.derivedRegistry.status(runtimeValue.store.db).find((entry) => entry.name === name),
  );
  if (!status) throw new Error('缺少派生数据状态：' + name);
  return status;
}
