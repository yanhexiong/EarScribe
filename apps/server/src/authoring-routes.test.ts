import { configureTestModels } from '../../../tests/helpers/model-settings.js';
import { drainDerivedDataForTest } from '../../../tests/helpers/derived-data.js';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import JSZip from 'jszip';
import ffmpeg from '@ffmpeg-installer/ffmpeg';
import { buildServerForTest as buildServer } from '../../../tests/helpers/server.js';
import { defaultAdapters, JobRunner } from '../../worker/src/runner.js';
import {
  attachVideo,
  RapidOcrEngine,
  previewSubtitleOcr,
  videoFrame,
  videoFrameBatch,
  videoDirectory,
  runtimeRecordDecoders,
  saveMedia,
  runTool,
  probe,
  planShelfExport,
  getExport,
  type Runtime,
  type SubtitleOcrEngine,
} from '@listening/runtime';
import { saveTranslation } from '@listening/domain';
import { createDefaultTextParser, alignAudioText } from '@listening/materials';
import type { ShelfExportOptions } from '@listening/contracts';
let dir: string, built: Awaited<ReturnType<typeof buildServer>>, runtime: Runtime;
const engine: SubtitleOcrEngine = {
  name: 'fixture OCR',
  recognize: vi.fn(async () => [
    { text: "We're gonna need more storage.", confidence: 0.94 },
    { text: '我们需要更多存储空间。', confidence: 0.95 },
  ]),
};
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-handoff-'));
  built = await buildServer({ dataDir: dir, serveWeb: false, subtitleOcrEngine: engine });
  runtime = built.runtime;
  vi.mocked(engine.recognize).mockClear();
});
afterEach(async () => {
  await built.server.close();
  await rm(dir, { recursive: true, force: true });
});
const api = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  payload?: unknown,
) =>
  built.server.inject({
    method,
    url: '/api/v1' + path,
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
function material(text = 'We hear birds.\n\nWe go home.', duration = 4000) {
  let offset = 0;
  const lines = text.split('\n\n');
  return runtime.app.createMaterial({
    title: 'Fixture',
    mediaId: 'media',
    durationMs: duration,
    initialText: text,
    initialSegments: lines.map((text, i) => {
      const start = offset;
      offset += text.length + 2;
      return {
        text,
        textStartOffset: start,
        textEndOffset: start + text.length,
        timeStartMs: (i * duration) / lines.length,
        timeEndMs: ((i + 1) * duration) / lines.length,
        alignmentStatus: 'manual',
      };
    }),
  });
}
async function media(seconds = 4) {
  const path = join(dir, 'tmp', 'sample.wav');
  await runTool(ffmpeg.path, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=44100',
    '-t',
    String(seconds),
    path,
  ]);
  const bytes = await readFile(path);
  const saved = await saveMedia(dir, runtime.store, Readable.from(bytes), 'fixture.wav');
  runtime.store.remove('media', saved.id);
  runtime.store.put('media', 'media', { ...saved, id: 'media' });
  return bytes;
}
const options: ShelfExportOptions = {
  entryIds: [],
  mode: 'cloze',
  missingExercise: 'sentence',
  split: { kind: 'unit', maxMinutes: null },
  audio: { pauseSeconds: 0.25, repeat: 2, speed: 1.25, includeOriginal: true, sentenceClips: true },
  document: { title: '测试讲义', format: 'docx', answers: 'appendix', includeTranscript: true },
  translation: { include: 'answers', missing: 'blank', layout: 'columns' },
};
function shelfFixture() {
  const m = material();
  runtime.app.publishRevision(m.revision!.id, m.revision!.version);
  const ex = runtime.app.createExerciseDraft({
    materialId: m.material.id,
    materialRevisionId: m.revision!.id,
    title: '练习',
    segmentIds: m.segments.map((s) => s.id),
    blanks: [{ segmentId: m.segments[0]!.id, startOffset: 8, endOffset: 13 }],
  });
  runtime.app.publishExerciseVersion(ex.exerciseVersion.id, ex.exerciseVersion.version);
  let shelf = runtime.library.createShelf({ title: 'Series', kind: 'book' });
  shelf = runtime.library.addEntry(shelf.shelf.id, {
    expectedVersion: shelf.shelf.version,
    title: '第一章',
    kind: 'section',
  });
  const section = shelf.entries[0]!;
  shelf = runtime.library.addEntry(shelf.shelf.id, {
    expectedVersion: shelf.shelf.version,
    title: '第一节',
    kind: 'section',
    parentId: section.id,
  });
  const nested = shelf.entries.find((e) => e.title === '第一节')!;
  shelf = runtime.library.addEntry(shelf.shelf.id, {
    expectedVersion: shelf.shelf.version,
    title: '单元甲',
    kind: 'unit',
    parentId: nested.id,
    materialRevisionId: m.revision!.id,
    exerciseVersionId: ex.exerciseVersion.id,
  });
  shelf = runtime.library.addEntry(shelf.shelf.id, {
    expectedVersion: shelf.shelf.version,
    title: '单元乙',
    kind: 'unit',
    parentId: nested.id,
    materialRevisionId: m.revision!.id,
  });
  return {
    m,
    shelf,
    options: {
      ...options,
      entryIds: shelf.entries.filter((e) => e.kind === 'unit').map((e) => e.id),
    },
  };
}
describe('FE-03 translations', () => {
  it('uses optimistic versions, returns detailed missing errors, and inherits only exact text', async () => {
    const m = material(),
      revision = m.revision!.id,
      s = m.segments[0]!;
    const url = `/revisions/${revision}/translations/${s.id}`;
    const created = await api('PUT', url, { text: '我们听见鸟叫。', expectedVersion: null });
    expect(created.statusCode).toBe(200);
    expect(created.json().data).toMatchObject({ source: 'user', version: 1 });
    expect((await api('PUT', url, { text: 'stale', expectedVersion: null })).statusCode).toBe(409);
    const next = runtime.app.createRevision(m.material.id, {
      correctedText: 'We hear birds.\n\nWe leave now.',
      transcriptKind: 'provided',
      status: 'needs_review',
      segments: [
        {
          text: 'We hear birds.',
          textStartOffset: 0,
          textEndOffset: 14,
          timeStartMs: 0,
          timeEndMs: 2000,
        },
        {
          text: 'We leave now.',
          textStartOffset: 16,
          textEndOffset: 29,
          timeStartMs: 2000,
          timeEndMs: 4000,
        },
      ],
    });
    const translations = (await api('GET', `/revisions/${next.id}/translations`)).json().data;
    expect(translations.items).toHaveLength(1);
    expect(translations.items[0].text).toBe('我们听见鸟叫。');
    expect((await api('PUT', url, { text: '', expectedVersion: 1 })).json().data).toEqual({
      deleted: true,
    });
    const missing = await api('GET', '/revisions/missing/translations');
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.details).toBeTruthy();
    expect(
      (
        await api('PUT', `/revisions/${next.id}/translations/${s.id}`, {
          text: '跨版本',
          expectedVersion: null,
        })
      ).statusCode,
    ).toBe(404);
  });
  it('generates missing translations, preserves manual ones and stores model provenance', async () => {
    const m = material();
    configureTestModels(dir, {
      text: { apiKey: 'fixture', model: 'fixture', baseURL: 'http://127.0.0.1:1' },
    });
    runtime.store.run(
      (state) =>
        saveTranslation(
          state,
          m.revision!.id,
          m.segments[0]!.id,
          '手工译文',
          'user',
          null,
          new Date().toISOString(),
        ),
      { aggregate: 'revision', id: m.revision!.id },
    );
    const provider = {
      kind: 'text' as const,
      generateStructured: vi.fn(async () => ({
        data: { text: '我们回家。' },
        model: 'fixture',
        responseId: null,
        finishReason: null,
        usage: null,
      })),
    };
    const response = await api('POST', `/revisions/${m.revision!.id}/translations/generate`, {
      scope: 'model',
    });
    expect(response.statusCode).toBe(200);
    const task = response.json().data;
    await new JobRunner(runtime, { ...defaultAdapters(dir), text: () => provider }).runOnce();
    expect(runtime.jobs.get(task.id)?.output).toMatchObject({
      translatedCount: 1,
      skippedCount: 1,
    });
    expect(provider.generateStructured).toHaveBeenCalledTimes(1);
    const translations = (await api('GET', `/revisions/${m.revision!.id}/translations`)).json().data
      .items;
    expect(translations.map((t: { source: string }) => t.source)).toEqual(['user', 'model']);
    const retry = await api('POST', `/revisions/${m.revision!.id}/translations/generate`, {
      scope: 'missing',
    });
    await new JobRunner(runtime, { ...defaultAdapters(dir), text: () => provider }).runOnce();
    expect(runtime.jobs.get(retry.json().data.id)?.output).toMatchObject({
      translatedCount: 0,
      skippedCount: 2,
    });
  });
  it('cannot overwrite a manual edit or write results after a stop', async () => {
    const m = material();
    configureTestModels(dir, { text: { apiKey: 'fixture', model: 'fixture' } });
    const task = runtime.jobs.enqueue('translate_segments', {
      materialId: m.material.id,
      revisionId: m.revision!.id,
      scope: 'missing',
      segmentIds: [m.segments[0]!.id],
    });
    const provider = {
      kind: 'text' as const,
      generateStructured: vi.fn(async () => {
        runtime.store.runFullSnapshot((state) =>
          saveTranslation(
            state,
            m.revision!.id,
            m.segments[0]!.id,
            '保留人工结果',
            'user',
            null,
            new Date().toISOString(),
          ),
        );
        return {
          data: { text: '不能覆盖' },
          model: 'fixture',
          responseId: null,
          finishReason: null,
          usage: null,
        };
      }),
    };
    await new JobRunner(runtime, { ...defaultAdapters(dir), text: () => provider }).runOnce();
    expect(runtime.jobs.get(task.id)?.output).toMatchObject({ translatedCount: 0 });
    expect(runtime.store.readFullSnapshot().translations![0]!.text).toBe('保留人工结果');
    const stop = runtime.jobs.enqueue('translate_segments', {
      materialId: m.material.id,
      revisionId: m.revision!.id,
      scope: 'missing',
      segmentIds: [m.segments[1]!.id],
    });
    provider.generateStructured.mockImplementation(async () => {
      runtime.jobs.stop(stop.id);
      return {
        data: { text: '不应保存' },
        model: 'fixture',
        responseId: null,
        finishReason: null,
        usage: null,
      };
    });
    await new JobRunner(runtime, { ...defaultAdapters(dir), text: () => provider }).runOnce();
    expect(runtime.jobs.get(stop.id)?.status).toBe('cancelled');
    expect(runtime.store.readFullSnapshot().translations).toHaveLength(1);
  });
});
describe('FE-02 exports', () => {
  it('runs a daily passage export worker task with a matching DOCX appendix and audio file', async () => {
    await media();
    let { shelf, options: o, m } = shelfFixture();
    shelf = runtime.library.addEntry(shelf.shelf.id, {
      expectedVersion: shelf.shelf.version,
      title: '第二章',
      kind: 'section',
    });
    const secondChapter = shelf.entries.find((entry) => entry.title === '第二章')!;
    const secondUnit = shelf.entries.find((entry) => entry.title === '单元乙')!;
    shelf = runtime.library.updateEntry(shelf.shelf.id, secondUnit.id, {
      expectedVersion: shelf.shelf.version,
      parentId: secondChapter.id,
    });
    runtime.store.runFullSnapshot((state) =>
      saveTranslation(
        state,
        m.revision!.id,
        m.segments[0]!.id,
        '我们听见鸟叫。',
        'subtitle',
        null,
        new Date().toISOString(),
      ),
    );
    const daily = {
      ...o,
      entryIds: [...o.entryIds].reverse(),
      split: { kind: 'daily' as const, minutesPerDay: 2, crossSections: true },
      document: { ...o.document, layout: 'passage' as const },
      translation: {
        include: 'handout' as const,
        missing: 'blank' as const,
        layout: 'interleaved' as const,
      },
    };
    const queued = await api('POST', `/bookshelves/${shelf.shelf.id}/exports`, daily);
    expect(queued.statusCode).toBe(202);
    const { id: exportId, jobId } = queued.json().data;
    await new JobRunner(runtime).runOnce();
    expect(runtime.jobs.get(jobId)?.status).toBe('succeeded');
    const download = await api('GET', `/exports/${exportId}/download`);
    expect(download.statusCode).toBe(200);
    const archive = await JSZip.loadAsync(download.rawPayload);
    const docx = await JSZip.loadAsync(await archive.file('讲义.docx')!.async('nodebuffer'));
    const document = await docx.file('word/document.xml')!.async('string');
    const parts = getExport(runtime, exportId).parts;
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({
      title: '第 1 天',
      sectionPaths: [['第一章', '第一节'], ['第二章']],
    });
    expect(document).toContain('第 1 天：第一章 / 第一节 → 第二章');
    expect(document).toContain('Heading2');
    expect(document).toContain('（1）________');
    expect(document).toContain('我们听见鸟叫。');
    expect(document.lastIndexOf('<w:t xml:space="preserve">答案</w:t>')).toBeGreaterThan(
      document.lastIndexOf('（1）________'),
    );
    expect(document).toContain(`audio/${parts[0]!.audioFileName}`);
    expect(archive.file(`audio/${parts[0]!.audioFileName}`)).not.toBeNull();
    expect(await docx.file('word/footer1.xml')!.async('string')).toContain('PAGE');
  }, 30000);

  it('plans daily exports from unit estimates and records chapter paths and layout defaults', async () => {
    let { shelf, options: o } = shelfFixture();
    shelf = runtime.library.addEntry(shelf.shelf.id, {
      expectedVersion: shelf.shelf.version,
      title: '第二章',
      kind: 'section',
    });
    const secondChapter = shelf.entries.find((entry) => entry.title === '第二章')!;
    const secondUnit = shelf.entries.find((entry) => entry.title === '单元乙')!;
    shelf = runtime.library.updateEntry(shelf.shelf.id, secondUnit.id, {
      expectedVersion: shelf.shelf.version,
      parentId: secondChapter.id,
    });
    const daily = {
      ...o,
      entryIds: [...o.entryIds].reverse(),
      split: { kind: 'daily' as const, minutesPerDay: 2 },
      document: { ...o.document, layout: 'passage' as const },
      translation: {
        include: 'handout' as const,
        missing: 'blank' as const,
        layout: 'interleaved' as const,
      },
    };
    const plan = await api('POST', `/bookshelves/${shelf.shelf.id}/exports/plan`, daily);
    expect(plan.statusCode).toBe(200);
    expect(plan.json().data.defaults.minutesPerDay).toBe(
      runtime.library.getPlanSettings().dailyMinutes,
    );
    expect(plan.json().data.parts).toHaveLength(1);
    expect(plan.json().data.parts[0]).toMatchObject({
      title: '第 1 天',
      sectionPaths: [['第一章', '第一节'], ['第二章']],
      entryIds: [shelf.entries.find((entry) => entry.title === '单元甲')!.id, secondUnit.id],
    });
    expect(plan.json().data.warnings).toContain(
      '每日计划时长包含复习时间；本讲义按选定单元安排新内容，不包含复习。',
    );
    const oneChapter = planShelfExport(runtime, shelf.shelf.id, {
      ...daily,
      split: { ...daily.split, crossSections: true },
      entryIds: [shelf.entries.find((entry) => entry.title === '单元甲')!.id],
    }).plan;
    expect(oneChapter.parts[0]!.sectionPath).toEqual(['第一章', '第一节']);
    const sameSectionOnly = planShelfExport(runtime, shelf.shelf.id, {
      ...daily,
      split: { kind: 'daily', minutesPerDay: 2, crossSections: false },
    }).plan;
    expect(sameSectionOnly.parts).toHaveLength(2);
    expect(sameSectionOnly.parts.map((part) => part.sectionPaths)).toEqual([
      [['第一章', '第一节']],
      [['第二章']],
    ]);
    const invalidLayout = await api('POST', `/bookshelves/${shelf.shelf.id}/exports/plan`, {
      ...daily,
      translation: { ...daily.translation, layout: 'columns' },
    });
    expect(invalidLayout.statusCode).toBe(400);
    expect(invalidLayout.json().error.message).toContain('段落排版不支持分栏译文');
  });

  it('warns when an oversized unit contains a sentence longer than the daily cut', () => {
    const longMaterial = material('The reviewer opens the case.\n\nThe panel is sturdy.', 120_000);
    runtime.app.publishRevision(longMaterial.revision!.id, longMaterial.revision!.version);
    const draft = runtime.app.createExerciseDraft({
      materialId: longMaterial.material.id,
      materialRevisionId: longMaterial.revision!.id,
      title: 'Long unit',
      segmentIds: longMaterial.segments.map((segment) => segment.id),
      blanks: [{ segmentId: longMaterial.segments[0]!.id, startOffset: 4, endOffset: 12 }],
    });
    runtime.app.publishExerciseVersion(draft.exerciseVersion.id, draft.exerciseVersion.version);
    let shelf = runtime.library.createShelf({ title: 'Long export', kind: 'book' });
    shelf = runtime.library.addEntry(shelf.shelf.id, {
      expectedVersion: shelf.shelf.version,
      title: 'Long unit',
      kind: 'unit',
      materialRevisionId: longMaterial.revision!.id,
      exerciseVersionId: draft.exerciseVersion.id,
    });
    const unit = shelf.entries.find((entry) => entry.kind === 'unit')!;
    const plan = planShelfExport(runtime, shelf.shelf.id, {
      ...options,
      entryIds: [unit.id],
      split: { kind: 'daily', minutesPerDay: 1, crossSections: true },
    }).plan;
    expect(plan.parts).toHaveLength(2);
    expect(plan.warnings).toContain(
      '有单句超过一天的估算预算，无法在句内拆开，实际时长可能超过每日上限。',
    );
  });

  it('plans unit, section and duration parts without mutations and rejects foreign entries', async () => {
    const { shelf, options: o } = shelfFixture();
    const before = runtime.store.exportData();
    const unit = await api('POST', `/bookshelves/${shelf.shelf.id}/exports/plan`, o);
    expect(unit.statusCode).toBe(200);
    expect(unit.json().data.parts.map((p: { mode: string }) => p.mode)).toEqual([
      'cloze',
      'sentence',
    ]);
    const section = planShelfExport(runtime, shelf.shelf.id, {
      ...o,
      mode: 'sentence',
      split: { kind: 'section', level: 1, maxMinutes: null },
    }).plan;
    expect(section.parts).toHaveLength(1);
    expect(section.parts[0]!.title).toBe('第一章');
    const duration = planShelfExport(runtime, shelf.shelf.id, {
      ...o,
      mode: 'sentence',
      split: { kind: 'duration', targetMinutes: 4 / 60, crossSections: false },
    }).plan;
    expect(duration.parts).toHaveLength(2);
    expect(duration.parts.map((p) => p.sourceDurationMs)).toEqual([4000, 4000]);
    expect(runtime.store.exportData()).toEqual(before);
    expect(
      (
        await api('POST', `/bookshelves/${shelf.shelf.id}/exports/plan`, {
          ...o,
          entryIds: ['foreign'],
        })
      ).statusCode,
    ).toBe(400);
    const skipped = planShelfExport(runtime, shelf.shelf.id, {
      ...o,
      missingExercise: 'skip',
    }).plan;
    expect(skipped.skipped).toHaveLength(1);
  });
  it('renders real DOCX and timed MP3 files with matching filenames and deletes only the export', async () => {
    await media();
    const { m, shelf, options: o } = shelfFixture();
    runtime.store.runFullSnapshot((state) =>
      saveTranslation(
        state,
        m.revision!.id,
        m.segments[0]!.id,
        '我们听见鸟叫。',
        'subtitle',
        null,
        new Date().toISOString(),
      ),
    );
    // The fixture's full-snapshot translation write queues a projection rebuild.
    drainDerivedDataForTest(runtime);
    const before = runtime.store.readFullSnapshot();
    const response = await api('POST', `/bookshelves/${shelf.shelf.id}/exports`, o);
    expect(response.statusCode).toBe(202);
    const record = response.json().data;
    await new JobRunner(runtime).runOnce();
    expect(runtime.jobs.get(record.jobId)?.status, runtime.jobs.get(record.jobId)?.error).toBe(
      'succeeded',
    );
    const download = await api('GET', `/exports/${record.id}/download`);
    expect(download.statusCode).toBe(200);
    expect(download.headers['content-disposition']).toContain("filename*=UTF-8''");
    const zip = await JSZip.loadAsync(download.rawPayload);
    const doc = await JSZip.loadAsync(await zip.file('讲义.docx')!.async('nodebuffer'));
    const xml = await doc.file('word/document.xml')!.async('string');
    expect(xml).toContain('（1）________');
    expect(xml).toContain('1. birds');
    expect(xml).toContain('我们听见鸟叫。');
    for (const part of getExport(runtime, record.id).parts) {
      expect(xml).toContain(part.audioFileName);
      const file = join(dir, 'tmp', 'rendered.mp3');
      await writeFile(file, await zip.file('audio/' + part.audioFileName)!.async('nodebuffer'));
      expect(Math.abs((await probe(file)) - part.audioDurationMs)).toBeLessThan(150);
      expect(zip.file('original/' + part.audioFileName)).not.toBeNull();
    }
    expect(
      Object.keys(zip.files).filter((n) => n.startsWith('sentences/') && n.endsWith('.mp3')),
    ).toHaveLength(4);
    expect(runtime.store.readFullSnapshot()).toEqual(before);
    expect((await api('DELETE', `/exports/${record.id}`)).json().data).toEqual({ deleted: true });
    expect((await api('GET', `/exports/${record.id}/download`)).json().error.details).toBeTruthy();
  }, 30000);
  it('stops queued exports on deletion and excludes cache records from backup snapshots', async () => {
    const { shelf, options: o } = shelfFixture();
    const result = (await api('POST', `/bookshelves/${shelf.shelf.id}/exports`, o)).json().data;
    runtime.store.put('videoSources', 'cache', { anything: true });
    expect(
      runtime.store
        .exportData()
        .records.some((r) => ['exports', 'videoSources'].includes(r.collection)),
    ).toBe(false);
    await api('DELETE', `/exports/${result.id}`);
    expect(runtime.jobs.get(result.jobId)?.status).toBe('cancelled');
  });
});
describe('FE-01 picture source and subtitle tasks', () => {
  it('batch extraction matches individual seeks for changing frames, nonzero starts and the video tail', async () => {
    const m = material();
    const path = join(dir, 'tmp', 'changing.mp4');
    await runTool(ffmpeg.path, [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=8',
      '-t',
      '4',
      '-c:v',
      'libx264',
      path,
    ]);
    await attachVideo(runtime, m.material.id, path, null);
    const timestamps = [180, 305, 555, 1055, 2305, 3055, 3680, 3999];
    const region = { top: 0.5, bottom: 1, left: 0.1, right: 0.9 };
    const frames = await videoFrameBatch(runtime, m.material.id, timestamps, 320, region);
    for (const [index, atMs] of timestamps.entries()) {
      expect(frames[index], `frame at ${atMs} ms`).toEqual(
        await videoFrame(runtime, m.material.id, atMs, 320, region, undefined, false),
      );
    }
    expect(new Set(frames.map((f) => f.toString('base64'))).size).toBeGreaterThan(4);
    const tail = await videoFrameBatch(runtime, m.material.id, [3999], 320, region);
    expect(tail[0]).toEqual(frames.at(-1));
  });

  async function video() {
    const path = join(dir, 'tmp', 'source.mp4');
    await runTool(ffmpeg.path, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=black:size=640x360:rate=8',
      '-t',
      '4',
      '-c:v',
      'libx264',
      path,
    ]);
    return path;
  }
  it('validates video duration, serves cached JPEG frames and classifies bilingual lines', async () => {
    const m = material();
    const path = await video();
    const upload = new FormData();
    upload.set(
      'video',
      new Blob([new Uint8Array(await readFile(path))], { type: 'video/mp4' }),
      'original.mp4',
    );
    const request = new Request('http://localhost', { method: 'POST', body: upload });
    const uploaded = await built.server.inject({
      method: 'POST',
      url: `/api/v1/materials/${m.material.id}/video-source/upload`,
      headers: { 'content-type': request.headers.get('content-type')! },
      payload: Buffer.from(await request.arrayBuffer()),
    });
    expect(uploaded.statusCode).toBe(200);
    const pending = (await api('GET', `/materials/${m.material.id}/video-source`)).json().data;
    expect(pending).toMatchObject({ status: 'downloading', fetchJobId: expect.any(String) });
    await new JobRunner(runtime, defaultAdapters(dir)).runOnce();
    expect(
      runtime.jobs
        .get(pending.fetchJobId)
        ?.progress?.steps.find((step) => step.key === 'prepare-video'),
    ).toMatchObject({ status: 'completed', completedUnits: 4, unitLabel: '秒' });
    expect(
      (await api('GET', `/materials/${m.material.id}/video-source`)).json().data,
    ).toMatchObject({ status: 'ready', width: 640, height: 360 });
    const frame = await api(
      'GET',
      `/materials/${m.material.id}/video-source/frame?atMs=1000&width=320`,
    );
    expect(frame.headers['content-type']).toContain('image/jpeg');
    expect(frame.rawPayload.subarray(0, 2)).toEqual(Buffer.from([255, 216]));
    expect(
      (await api('GET', `/materials/${m.material.id}/video-source/frame?atMs=3999&width=320`))
        .statusCode,
    ).toBe(200);
    const preview = await api('POST', `/materials/${m.material.id}/subtitle-ocr/preview`, {
      region: { top: 0.5, bottom: 1, left: 0, right: 1 },
      lineFilter: 'english',
      timestampsMs: [1000, 2000],
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().data.frames[0].lines).toMatchObject([
      { language: 'en', kept: true },
      { language: 'zh', kept: false },
    ]);
    expect(
      (
        await api('POST', `/materials/${m.material.id}/subtitle-ocr/preview`, {
          region: { top: 1, bottom: 0, left: 0, right: 1 },
          lineFilter: 'english',
          timestampsMs: [0],
        })
      ).statusCode,
    ).toBe(400);
    await expect(
      attachVideo(runtime, material('Different.', 9000).material.id, path, null),
    ).rejects.toThrow('时长不一致');
    expect((await api('GET', '/materials/missing/video-source')).json().error.details).toBeTruthy();
  });

  it('retains the staged upload for the cancellable video task', async () => {
    const m = material();
    const path = await video();
    const upload = new FormData();
    upload.set(
      'video',
      new Blob([new Uint8Array(await readFile(path))], { type: 'video/mp4' }),
      'original.mov',
    );
    const request = new Request('http://localhost', { method: 'POST', body: upload });
    const uploaded = await built.server.inject({
      method: 'POST',
      url: `/api/v1/materials/${m.material.id}/video-source/upload`,
      headers: { 'content-type': request.headers.get('content-type')! },
      payload: Buffer.from(await request.arrayBuffer()),
    });
    expect(uploaded!.statusCode).toBe(200);
    const source = (await api('GET', `/materials/${m.material.id}/video-source`)).json().data;
    expect(source).toMatchObject({ status: 'downloading', fetchJobId: expect.any(String) });
    const task = runtime.jobs.get(source.fetchJobId);
    expect(task?.checkpoints.videoUploadAssetId).toBeTruthy();
    expect(
      runtime.store.get('importAssets', task!.checkpoints.videoUploadAssetId as string),
    ).toMatchObject({ taskId: task!.id, kind: 'video' });
    await new JobRunner(runtime, defaultAdapters(dir)).runOnce();
    expect(runtime.store.get('videoSources', m.material.id)).toMatchObject({
      materialId: m.material.id,
      sourceUrl: null,
    });
  });

  it('keeps an uploaded video available for retry after its task is cancelled', async () => {
    const m = material();
    const requestBody = new FormData();
    requestBody.set(
      'video',
      new Blob([new Uint8Array(await readFile(await video()))], { type: 'video/mp4' }),
      'source.mp4',
    );
    const request = new Request('http://localhost', { method: 'POST', body: requestBody });
    await built.server.inject({
      method: 'POST',
      url: `/api/v1/materials/${m.material.id}/video-source/upload`,
      headers: { 'content-type': request.headers.get('content-type')! },
      payload: Buffer.from(await request.arrayBuffer()),
    });
    const source = (await api('GET', `/materials/${m.material.id}/video-source`)).json().data;
    const task = runtime.jobs.get(source.fetchJobId);
    const assetId = task!.checkpoints.videoUploadAssetId as string;
    runtime.jobs.cancel(task!.id);
    expect(
      (await api('GET', `/materials/${m.material.id}/video-source`)).json().data,
    ).toMatchObject({ status: 'upload_required', reason: expect.stringContaining('重新上传') });
    expect(runtime.store.get('importAssets', assetId)).toMatchObject({ taskId: task!.id });
  });

  it('shows a replacement upload task over the cached video and keeps the old video on cancel', async () => {
    const m = material();
    await attachVideo(runtime, m.material.id, await video(), null);
    const previous = runtime.store.get(
      'videoSources',
      m.material.id,
      runtimeRecordDecoders.videoSources,
    )!;
    const previousPath = join(videoDirectory(runtime, m.material.id), previous.filename);
    const previousBytes = await readFile(previousPath);
    const upload = new FormData();
    upload.set(
      'video',
      new Blob([new Uint8Array(await readFile(await video()))], { type: 'video/mp4' }),
      'replacement.mp4',
    );
    const request = new Request('http://localhost', { method: 'POST', body: upload });
    await built.server.inject({
      method: 'POST',
      url: `/api/v1/materials/${m.material.id}/video-source/upload`,
      headers: { 'content-type': request.headers.get('content-type')! },
      payload: Buffer.from(await request.arrayBuffer()),
    });
    const pending = (await api('GET', `/materials/${m.material.id}/video-source`)).json().data;
    expect(pending).toMatchObject({ status: 'downloading', fetchJobId: expect.any(String) });
    expect(runtime.store.get('videoSources', m.material.id)).toEqual(previous);
    runtime.jobs.cancel(pending.fetchJobId);
    expect(
      (await api('GET', `/materials/${m.material.id}/video-source`)).json().data,
    ).toMatchObject({ status: 'ready', filename: previous.filename });
    expect(await readFile(previousPath)).toEqual(previousBytes);
  });

  it('merges frames into a new review revision, stores Chinese translations and reuses checkpoints on retry', async () => {
    const m = material();
    await attachVideo(runtime, m.material.id, await video(), null);
    const response = await api('POST', `/materials/${m.material.id}/subtitle-ocr`, {
      materialId: m.material.id,
      baseRevisionId: m.revision!.id,
      region: { top: 0.5, bottom: 1, left: 0, right: 1 },
      lineFilter: 'english',
      sampleFps: 2,
      rangeStartMs: null,
      rangeEndMs: null,
      segmentation: 'sentence',
      timing: 'subtitle',
      chineseAsTranslation: true,
    });
    expect(response.statusCode).toBe(200);
    const task = response.json().data;
    const before = runtime.store.readFullSnapshot().materialRevisions[0];
    await new JobRunner(runtime, { ...defaultAdapters(dir), subtitleOcr: engine }).runOnce();
    const done = runtime.jobs.get(task.id)!;
    expect(done.status, done.error).toBe('needs_review');
    expect(done.output).toMatchObject({ cueCount: 1, segmentCount: 1, translationCount: 1 });
    expect(runtime.store.readFullSnapshot().materialRevisions[0]).toEqual(before);
    const current = runtime.app.getMaterialDetail(m.material.id);
    expect(current.revision?.status).toBe('needs_review');
    expect(current.segments[0]?.text).toBe("We're gonna need more storage.");
    expect(runtime.store.readFullSnapshot().translations![0]?.source).toBe('subtitle');
    expect(done.progress?.steps.map((s) => s.key)).toEqual(['frames', 'merge', 'spelling', 'save']);
    expect(done.progress?.steps.every((s) => s.status === 'completed')).toBe(true);
  });

  it.each([
    ['Weneedmore storage. It works.', 'We need more storage. It works.'],
    ["But,nowthatthat'snolongerprofitable,", "But, now that that's no longer profitable,"],
  ])('repairs OCR spacing before aligning while retaining raw text: %s', async (raw, repaired) => {
    const m = material();
    await media();
    await attachVideo(runtime, m.material.id, await video(), null);
    const task = runtime.jobs.enqueue('subtitle_ocr', {
      materialId: m.material.id,
      baseRevisionId: m.revision!.id,
      region: { top: 0.5, bottom: 1, left: 0, right: 1 },
      lineFilter: 'english',
      sampleFps: 2,
      rangeStartMs: 2000,
      rangeEndMs: 2500,
      segmentation: 'cue',
      timing: 'align',
      chineseAsTranslation: false,
    });
    const adapters = defaultAdapters(dir);
    adapters.subtitleOcr = {
      name: 'fixture',
      recognize: async () => [{ text: raw, confidence: 0.99 }],
    };
    let clipPath = '';
    adapters.acousticAligner = {
      align: vi.fn(async (input) => {
        expect(input.document.segments).toHaveLength(1);
        expect(input.document.segments[0]?.text).toBe(repaired);
        expect(input.audio.originalOffsetMs).toBe(1000);
        expect(await probe(input.audioPath)).toBe(2500);
        clipPath = input.audioPath;
        input.onProgress?.({ label: 'fixture alignment', status: 'completed' });
        const result = alignAudioText({ document: input.document, audio: input.audio });
        result.segments = result.segments.map((segment) => ({
          ...segment,
          timeStartMs: 1750,
          timeEndMs: 2800,
          status: 'needs_review',
        }));
        return result;
      }),
    };
    await new JobRunner(runtime, adapters).runOnce();
    const done = runtime.jobs.get(task.id)!;
    expect(done.status, done.error).toBe('needs_review');
    const detail = runtime.app.getMaterialDetail(m.material.id);
    expect(detail.segments).toHaveLength(1);
    expect(detail.segments[0]).toMatchObject({
      timeStartMs: 1750,
      timeEndMs: 2800,
      playbackStartMs: 1670,
      playbackEndMs: 2920,
      alignmentStatus: 'needs_review',
    });
    expect(detail.revision?.rawText).toBe(raw);
    expect(detail.revision?.correctedText).toBe(repaired);
    expect(detail.segments[0]?.textEndOffset).toBe(repaired.length);
    expect(done.output).toMatchObject({
      spellingCheck: {
        issues: [],
      },
      spacingRepairCount: 1,
    });
    expect(runtime.store.get('alignments', detail.revision!.id)).toBeTruthy();
    await expect(readFile(clipPath)).rejects.toMatchObject({ code: 'ENOENT' });
    const check = await api('GET', `/revisions/${detail.revision!.id}/spelling-check`);
    expect(check.statusCode).toBe(200);
    expect(check.json().data).toMatchObject({
      revisionId: detail.revision!.id,
      revisionVersion: detail.revision!.version,
      issues: [],
    });
    expect(
      (await api('GET', '/revisions/missing/spelling-check')).json().error.details,
    ).toBeTruthy();
  });

  it.each(['first', 'last'])(
    'does not shorten a sentence when its %s word lacks acoustic timing',
    async (missing) => {
      const m = material();
      await media();
      await attachVideo(runtime, m.material.id, await video(), null);
      const task = runtime.jobs.enqueue('subtitle_ocr', {
        materialId: m.material.id,
        baseRevisionId: m.revision!.id,
        region: { top: 0, bottom: 1, left: 0, right: 1 },
        lineFilter: 'english',
        sampleFps: 2,
        rangeStartMs: null,
        rangeEndMs: null,
        segmentation: 'sentence',
        timing: 'align',
        chineseAsTranslation: false,
      });
      const adapters = defaultAdapters(dir);
      adapters.subtitleOcr = {
        name: 'fixture',
        recognize: async () => [{ text: 'We go.', confidence: 0.99 }],
      };
      adapters.acousticAligner = {
        align: async (input) => {
          const result = alignAudioText({ document: input.document, audio: input.audio });
          result.segments = result.segments.map((s) => ({
            ...s,
            timeStartMs: 1000,
            timeEndMs: 2000,
            status: 'needs_review',
          }));
          result.words = [
            {
              text: 'We',
              sourceStartOffset: 0,
              sourceEndOffset: 2,
              timeStartMs: null,
              timeEndMs: null,
              status: 'unmatched',
              confidence: null,
              evidence: [],
            },
            {
              text: 'go',
              sourceStartOffset: 3,
              sourceEndOffset: 5,
              timeStartMs: 1000,
              timeEndMs: 2000,
              status: 'needs_review',
              confidence: null,
              evidence: [],
            },
          ];
          if (missing === 'last') {
            Object.assign(result.words[0]!, {
              timeStartMs: 1000,
              timeEndMs: 2000,
              status: 'needs_review',
            });
            Object.assign(result.words[1]!, {
              timeStartMs: null,
              timeEndMs: null,
              status: 'unmatched',
            });
          }
          return result;
        },
      };
      await new JobRunner(runtime, adapters).runOnce();
      const done = runtime.jobs.get(task.id)!;
      expect(done.status, done.error).toBe('needs_review');
      expect(runtime.app.getMaterialDetail(m.material.id).segments[0]).toMatchObject({
        timeStartMs: 0,
        timeEndMs: 4000,
        alignmentStatus: 'needs_review',
      });
      expect((done.output as { warnings: string[] }).warnings.join('')).toContain('未用不完整');
    },
  );
  it('runs explicitly selected subtitle API preview and worker without local OCR', async () => {
    await built.server.close();
    built = await buildServer({ dataDir: dir, serveWeb: false });
    runtime = built.runtime;
    configureTestModels(dir, {
      text: {
        baseURL: 'https://vision.test/v1',
        model: 'vision-fixture',
        apiKey: 'vision-secret-round37-unique',
      },
    });
    const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const request = JSON.parse(init!.body as string);
      const images = request.messages[1].content.filter(
        (part: { type: string }) => part.type === 'image_url',
      );
      expect(images.length).toBeGreaterThan(0);
      expect(images.length).toBeLessThanOrEqual(8);
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  frames: images.map((_image: unknown, index: number) => ({
                    index,
                    englishLines: ["We're gonna need more storage."],
                    chineseLines: ['我们需要更多存储空间。'],
                    backgroundLines: [],
                  })),
                }),
              },
            },
          ],
        }),
      );
    });
    vi.stubGlobal('fetch', fetcher);
    try {
      const m = material();
      await attachVideo(runtime, m.material.id, await video(), null);
      const region = { top: 0.5, bottom: 1, left: 0, right: 1 };
      const preview = await api('POST', `/materials/${m.material.id}/subtitle-ocr/preview`, {
        engine: 'api',
        region,
        lineFilter: 'english',
        timestampsMs: [0, 1000],
      });
      expect(preview.statusCode, preview.body).toBe(200);
      expect(preview.json().data.engine).toContain('画面字幕识别 API');
      expect(preview.json().data.frames[0].lines[0]).toMatchObject({
        text: "We're gonna need more storage.",
        confidence: null,
        kept: true,
      });
      const response = await api('POST', `/materials/${m.material.id}/subtitle-ocr`, {
        engine: 'api',
        materialId: m.material.id,
        baseRevisionId: m.revision!.id,
        region,
        lineFilter: 'english',
        sampleFps: 2,
        rangeStartMs: null,
        rangeEndMs: null,
        segmentation: 'sentence',
        timing: 'subtitle',
        chineseAsTranslation: true,
      });
      expect(response.statusCode, response.body).toBe(200);
      await new JobRunner(runtime, defaultAdapters(dir)).runOnce();
      const done = runtime.jobs.get(response.json().data.id)!;
      expect(done.status, done.error).toBe('needs_review');
      expect(done.output).toMatchObject({
        cueCount: 1,
        translationCount: 1,
        spacingRepairCount: 0,
      });
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(engine.recognize).not.toHaveBeenCalled();
      expect(runtime.app.getMaterialDetail(m.material.id).revision?.status).toBe('needs_review');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

it('backs translations up, restores them and rejects dangling references', async () => {
  await media();
  const m = material();
  runtime.store.runFullSnapshot((state) =>
    saveTranslation(
      state,
      m.revision!.id,
      m.segments[0]!.id,
      '字幕译文',
      'subtitle',
      null,
      new Date().toISOString(),
    ),
  );
  const record = await runtime.backups.create(),
    bytes = await readFile(join(dir, 'backups', record.filename));
  const ready = await runtime.backups.validate(bytes);
  runtime.store.runFullSnapshot((state) => {
    state.translations = [];
  });
  await runtime.backups.apply(ready.id);
  expect(runtime.store.readFullSnapshot().translations![0]!.text).toBe('字幕译文');
  const zip = await JSZip.loadAsync(bytes);
  const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'));
  manifest.snapshot.state.translations[0].segmentId = 'invalid';
  zip.file('manifest.json', JSON.stringify(manifest));
  await expect(
    runtime.backups.validate(await zip.generateAsync({ type: 'nodebuffer' })),
  ).rejects.toThrow('译文引用');
});

it('keeps segment and translation IDs stable when saving an unchanged sentence', async () => {
  const m = material();
  runtime.store.runFullSnapshot((state) =>
    saveTranslation(
      state,
      m.revision!.id,
      m.segments[0]!.id,
      '未改变的句子',
      'user',
      null,
      new Date().toISOString(),
    ),
  );
  runtime.app.updateRevision(m.revision!.id, m.revision!.version, {
    correctedText: m.revision!.correctedText,
    status: 'needs_review',
    segments: m.segments.map((s) => ({
      id: s.id,
      text: s.text,
      textStartOffset: s.textStartOffset,
      textEndOffset: s.textEndOffset,
      timeStartMs: s.timeStartMs,
      timeEndMs: s.timeEndMs,
      alignmentStatus: s.alignmentStatus,
    })),
  });
  const current = runtime.app.getMaterialDetail(m.material.id);
  expect(current.segments.map((segment) => segment.id)).toEqual(
    m.segments.map((segment) => segment.id),
  );
  expect(runtime.store.readFullSnapshot().translations).toHaveLength(1);
  expect(runtime.store.readFullSnapshot().translations![0]!.segmentId).toBe(m.segments[0]!.id);
});

it('forks a ready revision once for autosave, then accepts ordered patches on stable draft IDs', async () => {
  const m = material();
  const originalIds = m.segments.map((segment) => segment.id);
  runtime.store.runFullSnapshot((state) =>
    saveTranslation(
      state,
      m.revision!.id,
      originalIds[0]!,
      '我们听见鸟叫。',
      'user',
      null,
      new Date().toISOString(),
    ),
  );
  runtime.app.publishRevision(m.revision!.id, m.revision!.version);
  const published = runtime.app.getMaterialDetail(m.material.id);
  const exercise = runtime.app.createExerciseDraft({
    materialId: m.material.id,
    materialRevisionId: published.revision!.id,
    title: 'Saved exercise',
    segmentIds: originalIds,
    blanks: [{ segmentId: originalIds[0]!, startOffset: 8, endOffset: 13 }],
  });
  runtime.app.publishExerciseVersion(exercise.exerciseVersion.id, exercise.exerciseVersion.version);

  const sendSegments = (ids: readonly string[], firstText = 'We hear birds.') => [
    {
      id: ids[0],
      text: firstText,
      textStartOffset: 0,
      textEndOffset: firstText.length,
    },
    {
      id: ids[1],
      text: m.segments[1]!.text,
      textStartOffset: firstText.length + 2,
      textEndOffset: firstText.length + 2 + m.segments[1]!.text.length,
    },
  ];
  const forked = await api('POST', `/revisions/${published.revision!.id}/autosave`, {
    expectedVersion: published.revision!.version,
    correctedText: 'We hear birds.\n\nWe go home.',
    segments: sendSegments(originalIds),
  });
  expect(forked.statusCode).toBe(200);
  const forkBody = forked.json().data;
  expect(forkBody.forked).toBe(true);
  expect(forkBody.revision.parentRevisionId).toBe(published.revision!.id);
  expect(Object.keys(forkBody.segmentIdMap)).toEqual(originalIds);
  const draftId = forkBody.revision.id as string;
  const draftIds = originalIds.map((id) => forkBody.segmentIdMap[id] as string);
  expect(draftIds.every((id, index) => id !== originalIds[index])).toBe(true);
  expect(
    runtime.store
      .readFullSnapshot()
      .translations?.find((item) => item.revisionId === draftId && item.segmentId === draftIds[0])
      ?.text,
  ).toBe('我们听见鸟叫。');

  const duplicateBaseSave = await api('POST', `/revisions/${published.revision!.id}/autosave`, {
    expectedVersion: published.revision!.version,
    correctedText: 'stale base write',
    segments: sendSegments(originalIds, 'stale base write'),
  });
  expect(duplicateBaseSave.statusCode).toBe(409);
  expect(duplicateBaseSave.json().error.details).toMatchObject({
    workingRevisionId: draftId,
    currentVersion: forkBody.revision.version,
  });

  const first = await api('PATCH', `/revisions/${draftId}/autosave`, {
    expectedVersion: forkBody.revision.version,
    correctedText: 'We hear birds!\n\nWe go home.',
    segments: sendSegments(draftIds, 'We hear birds!'),
  });
  expect(first.statusCode).toBe(200);
  expect(first.json().data).toMatchObject({ forked: false, revision: { id: draftId, version: 2 } });
  const second = await api('PATCH', `/revisions/${draftId}/autosave`, {
    expectedVersion: first.json().data.revision.version,
    correctedText: 'We hear birds!\n\nWe arrived home.',
    segments: [
      sendSegments(draftIds, 'We hear birds!')[0],
      {
        id: draftIds[1],
        text: 'We arrived home.',
        textStartOffset: 'We hear birds!'.length + 2,
        textEndOffset: 'We hear birds!'.length + 2 + 'We arrived home.'.length,
      },
    ],
  });
  expect(second.statusCode).toBe(200);
  expect(second.json().data.revision).toMatchObject({ id: draftId, version: 3 });
  expect(
    runtime.store
      .readFullSnapshot()
      .materialRevisions.filter((r) => r.parentRevisionId === published.revision!.id),
  ).toHaveLength(1);
  const stale = await api('PATCH', `/revisions/${draftId}/autosave`, {
    expectedVersion: 1,
    correctedText: 'stale patch',
    segments: sendSegments(draftIds, 'stale patch'),
  });
  expect(stale.statusCode).toBe(409);
  expect(stale.json().error.details).toMatchObject({ currentVersion: 3, actualVersion: 3 });

  const current = runtime.app.getMaterialDetail(m.material.id);
  expect(current.revision?.id).toBe(draftId);
  expect(current.segments.map((segment) => segment.id)).toEqual(draftIds);
  expect(current.segments[0]?.alignmentStatus).toBe('manual');
  expect(
    runtime.store
      .read({ aggregate: 'revision', id: published.revision!.id })
      .materialRevisions.find((revision) => revision.id === published.revision!.id)?.status,
  ).toBe('ready');
  expect(
    runtime.store
      .readFullSnapshot()
      .exerciseVersions.find((v) => v.id === exercise.exerciseVersion.id)?.materialRevisionId,
  ).toBe(published.revision!.id);
});

it('rejects foreign segment IDs on autosave without changing either material', async () => {
  const first = material('First sentence.');
  const second = material('Other sentence.');
  const response = await api('PATCH', `/revisions/${first.revision!.id}/autosave`, {
    expectedVersion: first.revision!.version,
    correctedText: 'Other sentence.',
    segments: [
      {
        id: second.segments[0]!.id,
        text: second.segments[0]!.text,
        textStartOffset: 0,
        textEndOffset: second.segments[0]!.text.length,
      },
    ],
  });

  expect(response.statusCode).toBe(400);
  expect(
    runtime.app.getMaterialDetail(first.material.id).segments.map((segment) => segment.id),
  ).toEqual([first.segments[0]!.id]);
  expect(runtime.app.getMaterialDetail(second.material.id).segments[0]!.id).toBe(
    second.segments[0]!.id,
  );
});

it('keeps the sentence and translation IDs while marking an edited translation for review', () => {
  const m = material('We hear birds.');
  runtime.store.runFullSnapshot((state) =>
    saveTranslation(
      state,
      m.revision!.id,
      m.segments[0]!.id,
      '我们听见鸟叫。',
      'user',
      null,
      new Date().toISOString(),
    ),
  );
  runtime.app.updateRevision(m.revision!.id, m.revision!.version, {
    correctedText: 'We hear birds!',
    status: 'needs_review',
    segments: [
      {
        id: m.segments[0]!.id,
        text: 'We hear birds!',
        textStartOffset: 0,
        textEndOffset: 14,
        timeStartMs: m.segments[0]!.timeStartMs,
        timeEndMs: m.segments[0]!.timeEndMs,
        alignmentStatus: 'manual',
      },
    ],
  });

  const current = runtime.app.getMaterialDetail(m.material.id);
  expect(current.segments[0]!.id).toBe(m.segments[0]!.id);
  expect(current.segments[0]!.text).toBe('We hear birds!');
  expect(current.segments[0]!.translationNeedsReview).toBe(true);
  const translation = runtime.store.readFullSnapshot().translations![0]!;
  expect(translation).toMatchObject({
    revisionId: m.revision!.id,
    segmentId: m.segments[0]!.id,
    text: '我们听见鸟叫。',
  });
});

it('retains only referenced IDs while creating and deleting transcript sentences', async () => {
  const m = material();
  const oldIds = m.segments.map((segment) => segment.id);
  const response = await api('PATCH', `/revisions/${m.revision!.id}`, {
    expectedVersion: m.revision!.version,
    correctedText: 'We hear birds and sing.',
    status: 'needs_review',
    segments: [
      {
        ...m.segments[0]!,
        id: oldIds[0],
        text: 'We hear birds and sing.',
        textStartOffset: 0,
        textEndOffset: 23,
      },
    ],
  });
  expect(response.statusCode).toBe(200);
  const updated = runtime.app.getMaterialDetail(m.material.id);
  expect(updated.segments).toHaveLength(1);
  expect(updated.segments[0]!.id).toBe(oldIds[0]);
  expect(updated.segments[0]!.ordinal).toBe(0);
  expect(runtime.store.readFullSnapshot().segments).not.toContainEqual(
    expect.objectContaining({ id: oldIds[1] }),
  );
});

it('rejects a segment ID owned by another revision without changing either revision', async () => {
  const first = material();
  const second = material('Different material sentence.');
  const firstBefore = runtime.app.getMaterialDetail(first.material.id);
  const response = await api('PATCH', `/revisions/${first.revision!.id}`, {
    expectedVersion: first.revision!.version,
    correctedText: first.revision!.correctedText,
    status: 'needs_review',
    segments: first.segments.map((segment, index) => ({
      id: index === 0 ? second.segments[0]!.id : segment.id,
      text: segment.text,
      textStartOffset: segment.textStartOffset,
      textEndOffset: segment.textEndOffset,
      timeStartMs: segment.timeStartMs,
      timeEndMs: segment.timeEndMs,
      alignmentStatus: segment.alignmentStatus,
    })),
  });

  expect(response.statusCode).toBe(400);
  expect(
    runtime.app.getMaterialDetail(first.material.id).segments.map((segment) => segment.id),
  ).toEqual(firstBefore.segments.map((segment) => segment.id));
  expect(runtime.app.getMaterialDetail(second.material.id).segments[0]!.id).toBe(
    second.segments[0]!.id,
  );
});

it('retains user translations when subtitle recognition creates a new version', async () => {
  const m = material("We're gonna need more storage.");
  runtime.store.runFullSnapshot((state) =>
    saveTranslation(
      state,
      m.revision!.id,
      m.segments[0]!.id,
      '这是人工校正的译文',
      'user',
      null,
      new Date().toISOString(),
    ),
  );
  const newer = runtime.app.createRevision(m.material.id, {
    correctedText: m.revision!.correctedText,
    transcriptKind: 'provided',
    status: 'needs_review',
    segments: m.segments.map((segment) => ({
      text: segment.text,
      textStartOffset: segment.textStartOffset,
      textEndOffset: segment.textEndOffset,
      timeStartMs: segment.timeStartMs,
      timeEndMs: segment.timeEndMs,
      alignmentStatus: segment.alignmentStatus,
    })),
  });
  const newerSegment = runtime.app.getMaterialDetail(m.material.id).segments[0]!;
  runtime.store.runFullSnapshot((state) =>
    saveTranslation(
      state,
      newer.id,
      newerSegment.id,
      '另一份修订的译文',
      'user',
      1,
      new Date().toISOString(),
    ),
  );
  const path = join(dir, 'tmp', 'source.mp4');
  await runTool(ffmpeg.path, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=black:size=640x360:rate=4',
    '-t',
    '4',
    '-c:v',
    'libx264',
    path,
  ]);
  await attachVideo(runtime, m.material.id, path, null);
  const task = runtime.jobs.enqueue('subtitle_ocr', {
    materialId: m.material.id,
    baseRevisionId: m.revision!.id,
    region: { top: 0.5, bottom: 1, left: 0, right: 1 },
    lineFilter: 'english',
    sampleFps: 2,
    rangeStartMs: null,
    rangeEndMs: null,
    segmentation: 'sentence',
    timing: 'align',
    chineseAsTranslation: true,
  });
  const adapters = defaultAdapters(dir);
  adapters.subtitleOcr = engine;
  adapters.acousticAligner = {
    align: async () => {
      throw new Error('模拟对齐失败');
    },
  };
  const runner = new JobRunner(runtime, adapters);
  // The full snapshot invalidates projections. Their rebuild may precede this task.
  while (runtime.jobs.getMetadata(task.id)?.status === 'queued' && (await runner.runOnce())) {}
  const job = runtime.jobs.get(task.id)!;
  expect(job.status, job.error).toBe('needs_review');
  expect(job.output).toMatchObject({
    lowConfidenceCount: 0,
    timingReviewCount: 1,
    translationCount: 1,
  });
  const current = runtime.app.getMaterialDetail(m.material.id);
  expect(current.segments[0]).toMatchObject({
    timeStartMs: 0,
    timeEndMs: 4000,
    alignmentStatus: 'needs_review',
  });
  expect(
    runtime.store
      .readFullSnapshot()
      .translations!.find((t) => t.revisionId === current.revision!.id)?.text,
  ).toBe('这是人工校正的译文');
});

it('export model translation writes to the shared layer and subsequent exports reuse it', async () => {
  await media();
  const { m, shelf, options: o } = shelfFixture();
  configureTestModels(dir, { text: { apiKey: 'fixture', model: 'fixture' } });
  runtime.store.run(
    (state) =>
      saveTranslation(
        state,
        m.revision!.id,
        m.segments[0]!.id,
        '字幕已有译文',
        'subtitle',
        null,
        new Date().toISOString(),
      ),
    { aggregate: 'revision', id: m.revision!.id },
  );
  const provider = {
    kind: 'text' as const,
    generateStructured: vi.fn(async () => ({
      data: { text: '模型补全译文' },
      model: 'fixture',
      responseId: null,
      finishReason: null,
      usage: null,
    })),
  };
  const create = () =>
    api('POST', `/bookshelves/${shelf.shelf.id}/exports`, {
      ...o,
      translation: { include: 'answers', missing: 'model', layout: 'interleaved' },
      audio: { ...o.audio, includeOriginal: false, sentenceClips: false },
    });
  const first = (await create()).json().data;
  await new JobRunner(runtime, { ...defaultAdapters(dir), text: () => provider }).runOnce();
  expect(runtime.jobs.get(first.jobId)?.status, runtime.jobs.get(first.jobId)?.error).toBe(
    'succeeded',
  );
  expect(provider.generateStructured).toHaveBeenCalledTimes(1);
  const second = (await create()).json().data;
  await new JobRunner(runtime, { ...defaultAdapters(dir), text: () => provider }).runOnce();
  expect(runtime.jobs.get(second.jobId)?.status).toBe('succeeded');
  expect(provider.generateStructured).toHaveBeenCalledTimes(1);
  expect(runtime.store.readFullSnapshot().translations!.map((t) => t.source)).toEqual([
    'subtitle',
    'model',
  ]);
}, 30000);

it.skipIf(process.env.LISTENING_TEST_DOCUMENT_TOOLS !== '1')(
  'renders a real PDF handout and separate PDF answers with ReportLab',
  async () => {
    await media();
    const { shelf, options: o } = shelfFixture();
    const response = await api('POST', `/bookshelves/${shelf.shelf.id}/exports`, {
      ...o,
      mode: 'sentence',
      document: { ...o.document, format: 'pdf', answers: 'separate' },
      audio: { ...o.audio, repeat: 1, includeOriginal: false, sentenceClips: false },
    });
    const record = response.json().data;
    await new JobRunner(runtime).runOnce();
    expect(runtime.jobs.get(record.jobId)?.status, runtime.jobs.get(record.jobId)?.error).toBe(
      'succeeded',
    );
    const zip = await JSZip.loadAsync(
      (await api('GET', `/exports/${record.id}/download`)).rawPayload,
    );
    for (const name of ['讲义.pdf', '答案.pdf'])
      expect((await zip.file(name)!.async('nodebuffer')).subarray(0, 5).toString()).toBe('%PDF-');
    const answer = await createDefaultTextParser().parse({
      format: 'pdf',
      content: await zip.file('答案.pdf')!.async('uint8array'),
    });
    expect(answer.text).toContain('We hear birds.');
    expect(answer.text).toContain('答案');
    const handout = await createDefaultTextParser().parse({
      format: 'pdf',
      content: await zip.file('讲义.pdf')!.async('uint8array'),
    });
    expect(handout.text).not.toContain('We hear birds.');
  },
  60000,
);

it.skipIf(!process.env.LISTENING_TEST_OCR_IMAGE)(
  'uses the real local RapidOCR engine on a synthetic bilingual video',
  async () => {
    const m = material();
    const path = join(dir, 'tmp', 'bilingual.mp4');
    await runTool(ffmpeg.path, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-loop',
      '1',
      '-i',
      process.env.LISTENING_TEST_OCR_IMAGE!,
      '-t',
      '4',
      '-r',
      '4',
      '-pix_fmt',
      'yuv420p',
      '-c:v',
      'libx264',
      path,
    ]);
    await attachVideo(runtime, m.material.id, path, null);
    const actual = new RapidOcrEngine({ bilingual: true });
    try {
      const result = await previewSubtitleOcr(
        runtime,
        m.material.id,
        {
          region: { top: 0, bottom: 1, left: 0, right: 1 },
          lineFilter: 'english',
          timestampsMs: [500, 1000],
        },
        actual,
      );
      expect(result.frames[0]!.lines).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            text: "We're gonna need more storage.",
            language: 'en',
            kept: true,
          }),
          expect.objectContaining({ text: '我们需要更多存储空间。', language: 'zh', kept: false }),
        ]),
      );
    } finally {
      actual.close();
    }
  },
  60000,
);

it('keeps stopped OCR tasks from creating revisions and lets the same task retry', async () => {
  const m = material(),
    path = join(dir, 'tmp', 'stop.mp4');
  await runTool(ffmpeg.path, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=black:size=320x180:rate=4',
    '-t',
    '4',
    '-c:v',
    'libx264',
    path,
  ]);
  await attachVideo(runtime, m.material.id, path, null);
  const task = runtime.jobs.enqueue('subtitle_ocr', {
    materialId: m.material.id,
    baseRevisionId: m.revision!.id,
    region: { top: 0, bottom: 1, left: 0, right: 1 },
    lineFilter: 'english',
    sampleFps: 2,
    rangeStartMs: 0,
    rangeEndMs: 1000,
    segmentation: 'cue',
    timing: 'subtitle',
    chineseAsTranslation: false,
  });
  let calls = 0;
  const stopping: SubtitleOcrEngine = {
    name: 'stopping',
    recognize: async () => {
      calls++;
      runtime.jobs.stop(task.id);
      return [{ text: 'Low confidence text.', confidence: 0.4 }];
    },
  };
  await new JobRunner(runtime, { ...defaultAdapters(dir), subtitleOcr: stopping }).runOnce();
  expect(runtime.jobs.get(task.id)?.status).toBe('cancelled');
  expect(runtime.store.readFullSnapshot().materialRevisions).toHaveLength(1);
  const restarted = await api('POST', `/jobs/${task.id}/retry`);
  expect(restarted.statusCode).toBe(200);
  const low: SubtitleOcrEngine = {
    name: 'low',
    recognize: async () => [{ text: 'Low confidence text.', confidence: 0.4 }],
  };
  await new JobRunner(runtime, { ...defaultAdapters(dir), subtitleOcr: low }).runOnce();
  expect(runtime.jobs.get(task.id)?.output).toMatchObject({
    lowConfidenceCount: 1,
    translationCount: 0,
  });
  expect(runtime.store.readFullSnapshot().materialRevisions).toHaveLength(2);
});

it('uses an explicit export root and keeps hard maximum cuts between sentences', () => {
  const { shelf, options: o } = shelfFixture();
  const nested = shelf.entries.find((e) => e.title === '第一节')!;
  const top = planShelfExport(runtime, shelf.shelf.id, {
    ...o,
    split: { kind: 'section', level: 1, maxMinutes: null },
    rootEntryId: null,
  }).plan;
  const subtree = planShelfExport(runtime, shelf.shelf.id, {
    ...o,
    split: { kind: 'section', level: 1, maxMinutes: null },
    rootEntryId: nested.id,
  }).plan;
  expect(top.parts).toHaveLength(1);
  expect(top.parts[0]!.title).toBe('第一章');
  expect(subtree.parts[0]!.title).toBe('第一节');
  expect(top.parts[0]!.mode).toBe('cloze');
  const capped = planShelfExport(runtime, shelf.shelf.id, {
    ...o,
    mode: 'sentence',
    split: { kind: 'section', level: 1, maxMinutes: 3 / 60 },
  }).plan;
  expect(capped.parts).toHaveLength(4);
  expect(capped.parts.every((p) => p.sentenceCount === 1 && p.sourceDurationMs <= 3000)).toBe(true);
});
