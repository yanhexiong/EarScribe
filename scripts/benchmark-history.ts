import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { createSyntheticWav, targetWordAt } from './fixtures/round21-history-generator.js';

interface CliOptions {
  codeRoot: string;
  sourceCommit: string;
  samples: 3 | 5 | 9;
  sourceManifestSha256?: string;
  sourceFileCount?: number;
  fixturePath: string;
  outputPath: string;
  label: string;
  worker: boolean;
}

interface SampleResult {
  statusCode: number;
  responseBytes?: number;
  body?: string;
}

interface BenchmarkResult {
  label: string;
  sampleCount: 3 | 5 | 9;
  codeRoot: string;
  sourceCommit: string;
  sourceManifestSha256: string;
  sourceFileCount: number;
  dataDir: string;
  measuredAt: string;
  fixtureSha256: string;
  fixtureBytes: number;
  counts: Record<string, number>;
  setupMs: number;
  semanticFingerprints: Record<string, { sha256: string; projection: Record<string, unknown> }>;
  methodology: string;
  measurements: Record<
    string,
    {
      repetitions: number;
      medianMs: number;
      samplesMs: number[];
      statusCodes: number[];
      errors?: { sample: number; statusCode: number; message: string }[];
      responseBytes?: number[];
    }
  >;
  writePersistenceChecks: {
    submitAttempt: { sessionId: string; submitted: boolean; attemptCount: number }[];
    editSentence: { revisionId: string; saved: boolean; version: number | null }[];
  };
}

function options(): CliOptions {
  const codeRoot = requiredArgument('--code-root');
  return {
    codeRoot: resolve(codeRoot),
    sourceCommit: requiredArgument('--source-commit'),
    samples: sampleCountArgument(),
    sourceManifestSha256: process.argv.includes('--source-manifest-sha256')
      ? requiredArgument('--source-manifest-sha256')
      : undefined,
    sourceFileCount: process.argv.includes('--source-file-count')
      ? Number(requiredArgument('--source-file-count'))
      : undefined,
    fixturePath: resolve(requiredArgument('--fixture')),
    outputPath: resolve(requiredArgument('--output')),
    label: requiredArgument('--label'),
    worker: process.argv.includes('--worker'),
  };
}

function sampleCountArgument(): 3 | 5 | 9 {
  if (!process.argv.includes('--samples')) return 9;
  const value = requiredArgument('--samples');
  if (value === '3') return 3;
  if (value === '5') return 5;
  if (value === '9') return 9;
  throw new Error('--samples must be 3, 5, or 9');
}

function verifySourceTree(codeRoot: string, sourceCommit: string) {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const objectFormatResult = spawnSync(
    'git',
    ['-C', repoRoot, 'rev-parse', '--show-object-format'],
    {
      encoding: 'utf8',
    },
  );
  if (objectFormatResult.status !== 0)
    throw new Error(`Cannot identify Git object format: ${objectFormatResult.stderr}`);
  const objectFormat = objectFormatResult.stdout.trim();
  if (objectFormat !== 'sha1' && objectFormat !== 'sha256')
    throw new Error(`Unsupported Git object format: ${objectFormat}`);
  const treeResult = spawnSync(
    'git',
    ['-C', repoRoot, 'ls-tree', '-r', '-z', '--full-tree', sourceCommit],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  );
  if (treeResult.status !== 0)
    throw new Error(`Cannot read source commit tree: ${treeResult.stderr}`);
  const manifestRows: string[] = [];
  const mismatches: string[] = [];
  for (const entry of treeResult.stdout.split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    const [mode, , expectedHash] = entry.slice(0, tab).split(' ');
    const relativePath = tab < 0 ? '' : entry.slice(tab + 1);
    if (!mode || !expectedHash || !relativePath) {
      mismatches.push(`invalid tree entry: ${entry.slice(0, 100)}`);
      continue;
    }
    if (mode === '160000') {
      manifestRows.push(`${mode} ${expectedHash} ${relativePath}`);
      continue;
    }
    const filename = join(codeRoot, relativePath);
    try {
      const bytes =
        mode === '120000' ? Buffer.from(readlinkSync(filename)) : readFileSync(filename);
      const actualHash = createHash(objectFormat)
        .update(`blob ${bytes.length}\0`)
        .update(bytes)
        .digest('hex');
      if (actualHash !== expectedHash) mismatches.push(`${relativePath}: ${actualHash}`);
      manifestRows.push(`${mode} ${actualHash} ${relativePath}`);
    } catch {
      mismatches.push(`${relativePath}: missing or unreadable`);
    }
  }
  if (mismatches.length)
    throw new Error(
      `Source checkout does not match ${sourceCommit}; ${mismatches.length} tracked mismatches: ${mismatches.slice(0, 10).join(', ')}`,
    );
  const manifest = manifestRows.sort().join('\n') + '\n';
  return {
    sourceManifestSha256: createHash('sha256').update(manifest).digest('hex'),
    sourceFileCount: manifestRows.length,
  };
}

function requiredArgument(name: string): string {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  if (!value || value.startsWith('--'))
    throw new Error(
      'Usage: benchmark-history.ts --code-root <checkout> --source-commit <hash> --fixture <fixture.json> --output <report.json> --label <name> [--samples 3|5|9]',
    );
  return value;
}

function runInTargetCheckout(config: CliOptions): void {
  const source = verifySourceTree(config.codeRoot, config.sourceCommit);
  console.log(
    JSON.stringify({ sourceCommit: config.sourceCommit, ...source, sourceVerification: 'matched' }),
  );
  const scriptPath = fileURLToPath(import.meta.url);
  const child = spawnSync(
    'pnpm',
    [
      'exec',
      'tsx',
      '--tsconfig',
      join(config.codeRoot, 'tsconfig.json'),
      scriptPath,
      '--code-root',
      config.codeRoot,
      '--source-commit',
      config.sourceCommit,
      '--samples',
      String(config.samples),
      '--source-manifest-sha256',
      source.sourceManifestSha256,
      '--source-file-count',
      String(source.sourceFileCount),
      '--fixture',
      config.fixturePath,
      '--output',
      config.outputPath,
      '--label',
      config.label,
      '--worker',
    ],
    {
      cwd: config.codeRoot,
      env: { ...process.env, TSX_TSCONFIG_PATH: join(config.codeRoot, 'tsconfig.json') },
      stdio: 'inherit',
    },
  );
  if (child.error) throw child.error;
  if (child.status !== 0)
    throw new Error(`Benchmark worker exited with status ${child.status ?? 'unknown'}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (isRecord(value)) return value;
  throw new Error(`${label} must be an object`);
}

function list(value: unknown, label: string): unknown[] {
  if (Array.isArray(value)) return value;
  throw new Error(`${label} must be an array`);
}

function string(value: unknown, label: string): string {
  if (typeof value === 'string') return value;
  throw new Error(`${label} must be a string`);
}

function integer(value: unknown, label: string): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  throw new Error(`${label} must be a nonnegative integer`);
}

function call(target: Record<string, unknown>, method: string, args: unknown[] = []): unknown {
  const callback = target[method];
  if (typeof callback !== 'function')
    throw new Error(`${method} is unavailable in target checkout`);
  return Reflect.apply(callback, target, args);
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function dataPayload(body: string): unknown {
  const parsed: unknown = JSON.parse(body);
  return isRecord(parsed) && Object.hasOwn(parsed, 'data') ? parsed.data : parsed;
}

function fieldString(value: unknown, key: string): string | null {
  if (!isRecord(value)) return null;
  const field = value[key];
  return typeof field === 'string' ? field : null;
}

function arrayFrom(value: unknown, ...keys: string[]): unknown[] {
  if (Array.isArray(value)) return value;
  if (!isRecord(value)) return [];
  for (const key of keys) {
    const field = value[key];
    if (Array.isArray(field)) return field;
  }
  return [];
}

function idOf(value: unknown): string | null {
  return fieldString(value, 'id');
}

function ids(values: readonly unknown[]): string[] {
  return values.flatMap((value) => {
    const id = idOf(value);
    return id === null ? [] : [id];
  });
}

function projectResponse(name: string, body: string): Record<string, unknown> {
  const data = dataPayload(body);
  if (name === 'materialDetailGet') {
    const segments = arrayFrom(data, 'segments');
    return {
      materialId: idOf(isRecord(data) ? data.material : undefined),
      revisionId: idOf(isRecord(data) ? data.revision : undefined),
      segmentIds: ids(segments),
      segmentCount: segments.length,
    };
  }
  if (name === 'exerciseGet') {
    const exerciseVersion = isRecord(data) ? data.exerciseVersion : undefined;
    const blanks = arrayFrom(data, 'blanks');
    const segments = arrayFrom(data, 'segments');
    return {
      exerciseVersionId: idOf(exerciseVersion),
      materialRevisionId: fieldString(exerciseVersion, 'materialRevisionId'),
      blankIds: ids(blanks),
      blankCount: blanks.length,
      segmentIds: ids(segments),
      segmentCount: segments.length,
    };
  }
  if (name === 'dueReviewsGet') {
    const items = arrayFrom(data, 'items');
    const cardIds = items.flatMap((item) => {
      const cardId = isRecord(item) ? idOf(item.card) : null;
      return cardId === null ? [] : [cardId];
    });
    return { cardIds, cardCount: cardIds.length };
  }
  if (name === 'todayPlanGet') {
    const tasks = arrayFrom(data, 'tasks');
    return {
      planId: idOf(data),
      taskIds: ids(tasks),
      taskCount: tasks.length,
      exerciseVersionIds: tasks.flatMap((task) => {
        const id = fieldString(task, 'exerciseVersionId');
        return id === null ? [] : [id];
      }),
      reviewCardIds: tasks.flatMap((task) => {
        const id = fieldString(task, 'reviewCardId');
        return id === null ? [] : [id];
      }),
    };
  }
  if (name === 'sessionsGet') {
    const entries = arrayFrom(data, 'items');
    const sessions = entries.flatMap((entry) => {
      if (!isRecord(entry)) return [];
      const session = entry.session;
      return session === undefined ? [] : [session];
    });
    return {
      sessionIds: ids(sessions),
      sessionCount: sessions.length,
      completedSegments: entries.reduce<number>(
        (total, entry) =>
          total +
          (isRecord(entry) && typeof entry.completedSegments === 'number'
            ? entry.completedSegments
            : 0),
        0,
      ),
      totalSegments: entries.reduce<number>(
        (total, entry) =>
          total +
          (isRecord(entry) && typeof entry.totalSegments === 'number' ? entry.totalSegments : 0),
        0,
      ),
    };
  }
  if (name === 'sessionDetailGet') {
    const attempts = arrayFrom(data, 'attempts');
    const segments = arrayFrom(data, 'segments');
    const blanks = arrayFrom(data, 'blanks');
    return {
      sessionId: idOf(isRecord(data) ? data.session : undefined),
      exerciseVersionId: idOf(isRecord(data) ? data.exerciseVersion : undefined),
      attemptIds: ids(attempts),
      attemptCount: attempts.length,
      segmentIds: ids(segments),
      segmentCount: segments.length,
      blankIds: ids(blanks),
      blankCount: blanks.length,
    };
  }
  if (name === 'jobsGet') {
    const tasks = arrayFrom(data, 'items');
    const statusCounts: Record<string, number> = {};
    const typeCounts: Record<string, number> = {};
    for (const task of tasks) {
      const status = fieldString(task, 'status');
      const type = fieldString(task, 'type');
      if (status) statusCounts[status] = (statusCounts[status] ?? 0) + 1;
      if (type) typeCounts[type] = (typeCounts[type] ?? 0) + 1;
    }
    return { jobIds: ids(tasks), jobCount: tasks.length, statusCounts, typeCounts };
  }
  throw new Error(`No semantic projection is defined for ${name}`);
}

function responseErrorMessage(body: string): string {
  try {
    const root: unknown = JSON.parse(body);
    if (isRecord(root) && isRecord(root.error) && typeof root.error.message === 'string')
      return root.error.message.slice(0, 300);
    return typeof root === 'string' ? root.slice(0, 300) : 'HTTP 请求失败';
  } catch {
    return body.slice(0, 300) || 'HTTP 请求失败';
  }
}

async function main(): Promise<void> {
  const config = options();
  if (!config.worker) return runInTargetCheckout(config);

  const fixtureBytes = readFileSync(config.fixturePath);
  const fixture = object(JSON.parse(fixtureBytes.toString('utf8')), 'fixture');
  const snapshot = fixture.snapshot;
  const media = object(fixture.media, 'fixture.media');
  const mediaWav = object(fixture.mediaWav, 'fixture.mediaWav');
  const operationIds = object(fixture.operationIds, 'fixture.operationIds');
  const counts = object(fixture.counts, 'fixture.counts');
  const sampleSessions = list(operationIds.submitSessionIds, 'operationIds.submitSessionIds')
    .map((value) => string(value, 'submit session id'))
    .slice(0, config.samples);
  const editRevisions = list(operationIds.editRevisionIds, 'operationIds.editRevisionIds')
    .map((value) => string(value, 'edit revision id'))
    .slice(0, config.samples);
  const setupStarted = performance.now();

  const outputDirectory = dirname(config.outputPath);
  mkdirSync(outputDirectory, { recursive: true, mode: 0o700 });
  const progressPath = `${config.outputPath}.progress.json`;
  const progress = {
    label: config.label,
    sampleCount: config.samples,
    codeRoot: config.codeRoot,
    sourceCommit: config.sourceCommit,
    sourceManifestSha256: config.sourceManifestSha256 ?? null,
    startedAt: new Date().toISOString(),
    currentMetric: 'setup',
    currentSample: 0,
    metricRepetitions: 0,
    completedSamples: 0,
    complete: false,
  };
  const writeProgress = () => {
    writeFileSync(progressPath, JSON.stringify(progress, null, 2) + '\n', { mode: 0o600 });
  };
  writeProgress();
  const dataDir = join(outputDirectory, 'runs', `${config.label}-${Date.now()}`);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });

  const runtimeModule = object(
    await import(pathToFileURL(join(config.codeRoot, 'packages/runtime/src/runtime.ts')).href),
    'runtime module',
  );
  const runtime = object(await call(runtimeModule, 'createRuntime', [dataDir]), 'runtime');
  const store = object(runtime.store, 'runtime.store');
  const app = object(runtime.app, 'runtime.app');
  const library = object(runtime.library, 'runtime.library');
  const backups = object(runtime.backups, 'runtime.backups');
  let server: Record<string, unknown> | undefined;
  const measurements: BenchmarkResult['measurements'] = {};
  const semanticFingerprints: BenchmarkResult['semanticFingerprints'] = {};

  try {
    const mediaFilename = string(media.filename, 'fixture.media.filename');
    const wav = createSyntheticWav(
      integer(mediaWav.sampleRate, 'fixture.mediaWav.sampleRate'),
      integer(mediaWav.durationSeconds, 'fixture.mediaWav.durationSeconds'),
    );
    if (wav.length !== integer(media.size, 'fixture.media.size'))
      throw new Error('Synthetic WAV size does not match fixture metadata');
    const wavHash = createHash('sha256').update(wav).digest('hex');
    if (wavHash !== string(media.sha256, 'fixture.media.sha256'))
      throw new Error('Synthetic WAV hash does not match fixture metadata');
    const mediaDir = join(dataDir, 'media');
    mkdirSync(mediaDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(mediaDir, mediaFilename), wav, { mode: 0o600 });
    call(store, 'replaceData', [snapshot]);
    call(library, 'generateTodayPlan', [{}]);

    const serverModule = object(
      await import(pathToFileURL(join(config.codeRoot, 'apps/server/src/server.ts')).href),
      'server module',
    );
    const built = object(
      await call(serverModule, 'buildServer', [{ runtime, serveWeb: false }]),
      'built server',
    );
    server = object(built.server, 'built.server');
    await call(server, 'ready');

    const setupMs = performance.now() - setupStarted;
    const materialId = string(operationIds.materialId, 'operationIds.materialId');
    const exerciseVersionId = string(
      operationIds.exerciseVersionId,
      'operationIds.exerciseVersionId',
    );
    const sessionId = string(operationIds.sessionId, 'operationIds.sessionId');
    const measure = async (
      name: string,
      repetitions: number,
      operation: (index: number) => Promise<SampleResult> | SampleResult,
      project?: (body: string) => Record<string, unknown>,
    ) => {
      const samples: number[] = [];
      const statusCodes: number[] = [];
      const errors: { sample: number; statusCode: number; message: string }[] = [];
      const responseBytes: number[] = [];
      progress.currentMetric = name;
      progress.currentSample = 0;
      progress.metricRepetitions = repetitions;
      for (let index = 0; index < repetitions; index++) {
        progress.currentSample = index + 1;
        const begin = performance.now();
        const result = await operation(index);
        samples.push(performance.now() - begin);
        statusCodes.push(result.statusCode);
        if (result.responseBytes !== undefined) responseBytes.push(result.responseBytes);
        if (result.statusCode < 200 || result.statusCode >= 300)
          errors.push({
            sample: index + 1,
            statusCode: result.statusCode,
            message: responseErrorMessage(result.body ?? ''),
          });
        if (index === 0 && project && result.body !== undefined && result.statusCode < 300) {
          const projection = project(result.body);
          semanticFingerprints[name] = {
            sha256: createHash('sha256').update(JSON.stringify(projection)).digest('hex'),
            projection,
          };
        } else if (index === 0 && result.body !== undefined && result.statusCode >= 300) {
          const projection = {
            statusCode: result.statusCode,
            message: responseErrorMessage(result.body),
          };
          semanticFingerprints[name] = {
            sha256: createHash('sha256').update(JSON.stringify(projection)).digest('hex'),
            projection,
          };
        }
        progress.completedSamples += 1;
        writeProgress();
      }
      measurements[name] = {
        repetitions,
        medianMs: median(samples),
        samplesMs: samples,
        statusCodes,
        ...(errors.length ? { errors } : {}),
        ...(responseBytes.length ? { responseBytes } : {}),
      };
    };

    const request = async (
      input: string | { method: string; url: string; payload?: unknown },
    ): Promise<SampleResult> => {
      const response = object(await call(server!, 'inject', [input]), 'HTTP response');
      const statusCode = integer(response.statusCode, 'HTTP response statusCode');
      const body = typeof response.body === 'string' ? response.body : '';
      return { statusCode, body, responseBytes: Buffer.byteLength(body) };
    };

    await measure(
      'materialDetailGet',
      config.samples,
      () => request(`/api/v1/materials/${materialId}`),
      (body) => projectResponse('materialDetailGet', body),
    );
    await measure(
      'exerciseGet',
      config.samples,
      () => request(`/api/v1/exercises/${exerciseVersionId}`),
      (body) => projectResponse('exerciseGet', body),
    );
    await measure(
      'dueReviewsGet',
      config.samples,
      () => request('/api/v1/reviews/due?limit=20'),
      (body) => projectResponse('dueReviewsGet', body),
    );
    await measure(
      'todayPlanGet',
      config.samples,
      () => request('/api/v1/daily-plan/today'),
      (body) => projectResponse('todayPlanGet', body),
    );
    await measure(
      'sessionsGet',
      config.samples,
      () => request('/api/v1/sessions'),
      (body) => projectResponse('sessionsGet', body),
    );
    await measure(
      'sessionDetailGet',
      config.samples,
      () => request(`/api/v1/sessions/${sessionId}`),
      (body) => projectResponse('sessionDetailGet', body),
    );
    await measure(
      'jobsGet',
      config.samples,
      () => request('/api/v1/jobs'),
      (body) => projectResponse('jobsGet', body),
    );

    await measure('submitAttempt', sampleSessions.length, (index) => {
      const targetSession = sampleSessions[index];
      if (!targetSession) throw new Error('Synthetic submit session is missing');
      const match = /^submit_session_(\d{3})$/u.exec(targetSession);
      if (!match) throw new Error(`Unexpected synthetic submit session id: ${targetSession}`);
      const materialKey = match[1];
      if (!materialKey) throw new Error(`Unexpected synthetic submit session id: ${targetSession}`);
      return request({
        method: 'POST',
        url: `/api/v1/sessions/${targetSession}/attempts`,
        payload: {
          segmentId: `segment_${materialKey}_000`,
          submissionId: `benchmark_submit_${materialKey}`,
          answersByBlank: { [`blank_${materialKey}_000`]: targetWordAt(0) },
        },
      });
    });

    const editRequests = editRevisions.map((revisionId) => {
      const materialMatch = /^revision_(\d{3})$/u.exec(revisionId);
      if (!materialMatch) throw new Error(`Unexpected synthetic revision id: ${revisionId}`);
      const materialKey = materialMatch[1];
      if (!materialKey) throw new Error(`Unexpected synthetic revision id: ${revisionId}`);
      const detail = object(
        call(app, 'getMaterialDetail', [`material_${materialKey}`]),
        'material detail for edit',
      );
      const segments = list(detail.segments, 'material detail segments');
      let offset = 0;
      const updatedTexts: string[] = [];
      const inputs = segments.map((value, segmentIndex) => {
        const segment = object(value, 'material segment');
        const originalText = string(segment.text, 'segment.text');
        const text = segmentIndex === 0 ? `${originalText} Updated.` : originalText;
        const textStartOffset = offset;
        const textEndOffset = textStartOffset + text.length;
        offset = textEndOffset + 1;
        updatedTexts.push(text);
        return {
          text,
          textStartOffset,
          textEndOffset,
          timeStartMs: segment.timeStartMs,
          timeEndMs: segment.timeEndMs,
          alignmentStatus: string(segment.alignmentStatus, 'segment.alignmentStatus'),
          excludedFromExercises: segment.excludedFromExercises === true,
        };
      });
      return {
        method: 'PATCH',
        url: `/api/v1/revisions/${revisionId}`,
        payload: {
          expectedVersion: 1,
          correctedText: updatedTexts.join('\n'),
          status: 'draft',
          segments: inputs,
        },
      };
    });
    await measure('editSentence', editRequests.length, (index) => {
      const input = editRequests[index];
      if (!input) throw new Error('Synthetic edit request is missing');
      return request(input);
    });

    const submitPersistenceChecks = sampleSessions.map((targetSession) => {
      const detail = object(call(app, 'getSessionDetail', [targetSession]), 'submitted session');
      const attempts = list(detail.attempts, 'submitted session attempts');
      const targetSegmentId = `segment_${targetSession.slice(-3)}_000`;
      return {
        sessionId: targetSession,
        submitted: attempts.some(
          (attempt) =>
            fieldString(attempt, 'segmentId') === targetSegmentId &&
            fieldString(attempt, 'submissionId') === `benchmark_submit_${targetSession.slice(-3)}`,
        ),
        attemptCount: attempts.length,
      };
    });
    const editPersistenceChecks = editRevisions.map((revisionId) => {
      const materialMatch = /^revision_(\d{3})$/u.exec(revisionId);
      const materialKey = materialMatch?.[1];
      if (!materialKey) throw new Error(`Unexpected synthetic revision id: ${revisionId}`);
      const detail = object(
        call(app, 'getMaterialDetail', [`material_${materialKey}`]),
        'edited material',
      );
      const revision = isRecord(detail.revision) ? detail.revision : undefined;
      const segments = list(detail.segments, 'edited material segments');
      const firstSegment = segments[0];
      const version = revision && typeof revision.version === 'number' ? revision.version : null;
      return {
        revisionId,
        saved:
          fieldString(revision, 'id') === revisionId &&
          fieldString(firstSegment, 'text')?.endsWith('Updated.') === true,
        version,
      };
    });

    const fullSnapshotMethod =
      typeof store.readFullSnapshot === 'function' ? 'readFullSnapshot' : 'read';
    const snapshotAndBackupSamples = Math.min(3, config.samples);
    await measure('fullSnapshot', snapshotAndBackupSamples, () => {
      call(store, fullSnapshotMethod);
      return { statusCode: 200 };
    });
    await measure('backupCreate', snapshotAndBackupSamples, async () => {
      await call(backups, 'create');
      return { statusCode: 200 };
    });

    const report: BenchmarkResult = {
      label: config.label,
      sampleCount: config.samples,
      codeRoot: config.codeRoot,
      sourceCommit: config.sourceCommit,
      sourceManifestSha256: config.sourceManifestSha256 ?? '',
      sourceFileCount: config.sourceFileCount ?? 0,
      dataDir,
      measuredAt: new Date().toISOString(),
      fixtureSha256: createHash('sha256').update(fixtureBytes).digest('hex'),
      fixtureBytes: fixtureBytes.length,
      counts: Object.fromEntries(
        Object.entries(counts).map(([key, value]) => [key, integer(value, `counts.${key}`)]),
      ),
      setupMs,
      semanticFingerprints,
      writePersistenceChecks: {
        submitAttempt: submitPersistenceChecks,
        editSentence: editPersistenceChecks,
      },
      methodology: `Sequential Fastify inject samples on an isolated synthetic SQLite database; setupMs measures runtime creation, fixture persistence, plan initialization, and server readiness. There are ${config.samples} samples for reads and writes, and ${snapshotAndBackupSamples} samples for fullSnapshot and BackupService.create. The first sample is included without a separate warm-up, so it includes cold-path effects. Submit/edit samples target distinct sessions or editable revisions; edit requests are prepared before timing, and response JSON is projected after timing. Semantic fingerprints retain IDs, counts, and statuses while omitting free text, timestamps, and request IDs. The shared synthetic WAV is 10 minutes, mono PCM16 at 8 kHz. No external providers, user records, credentials, or network services are used.`,
      measurements,
    };
    mkdirSync(dirname(config.outputPath), { recursive: true, mode: 0o700 });
    writeFileSync(config.outputPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
    progress.currentMetric = 'complete';
    progress.complete = true;
    writeProgress();
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (server) await call(server, 'close');
    call(store, 'close');
  }
}

await main();
