/** Isolated real FFmpeg/ZIP/DOCX export acceptance matrix; translations alone are mocked. */
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import JSZip from 'jszip';
import { JSDOM } from 'jsdom';
import ffmpeg from '@ffmpeg-installer/ffmpeg';
import {
  createRuntime,
  saveMedia,
  runTool,
  probe,
  readModelSettings,
  saveModelSettings,
  planShelfExport,
  type StoredExport,
} from '@listening/runtime';
import { saveTranslation } from '@listening/domain';
import type { ShelfExportOptions } from '@listening/contracts';
import { JobRunner, defaultAdapters } from '../apps/worker/src/runner.js';
import { runAuditTask } from './run-audit-task.js';
const { values } = parseArgs({ options: { output: { type: 'string' } } });
const root = values.output ?? (await mkdtemp(join(tmpdir(), 'listening-export-audit-')));
await mkdir(root, { recursive: true });
const runtime = await createRuntime(await mkdtemp(join(tmpdir(), 'listening-export-data-')));
const check = (condition: unknown, message: string) => {
  if (!condition) throw new Error(message);
};
const reports: unknown[] = [];
try {
  const settings = readModelSettings(runtime.dir);
  settings.providers.push({
    id: 'audit-text',
    name: 'Audit text model',
    protocol: 'openai-chat',
    baseURL: 'https://mock.invalid/v1',
    apiKey: 'fixture-not-a-real-key',
    structuredOutput: 'json_schema',
    models: [{ id: 'mock-translation', capabilities: ['text'] }],
  });
  settings.features.defaultText = { providerId: 'audit-text', model: 'mock-translation' };
  for (const feature of ['translation', 'cloze', 'summary', 'subtitleVision'] as const)
    settings.features[feature] = null;
  saveModelSettings(runtime.dir, settings);
  let shelf = runtime.library.createShelf({ title: 'Audit shelf', kind: 'book' });
  const add = (
    title: string,
    parentId: string | null,
    kind: 'section' | 'unit',
    extra: Record<string, string> = {},
  ) => {
    shelf = runtime.library.addEntry(shelf.shelf.id, {
      title,
      parentId,
      kind,
      expectedVersion: shelf.shelf.version,
      ...extra,
    });
    return shelf.entries.find((e) => e.title === title)!.id;
  };
  const durations = [3, 5, 7, 9, 4, 6, 8, 10];
  for (let i = 0; i < 8; i++) {
    const top = `Chapter ${Math.floor(i / 4)}`,
      mid = `Section ${Math.floor(i / 2)}`,
      deep = `Topic ${i}`;
    const topId = shelf.entries.find((e) => e.title === top)?.id ?? add(top, null, 'section');
    const midId = shelf.entries.find((e) => e.title === mid)?.id ?? add(mid, topId, 'section');
    const parent = add(deep, midId, 'section');
    const file = join(root, `source-${i}.wav`);
    await runTool(
      ffmpeg.path,
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        `sine=frequency=${330 + i * 55}:sample_rate=44100`,
        '-t',
        String(durations[i]),
        file,
      ],
      120000,
    );
    const media = await saveMedia(
      runtime.dir,
      runtime.store,
      Readable.from(await readFile(file)),
      `source-${i}.wav`,
    );
    const lines = [`We hear birds ${i}.`, `We hear music ${i}.`],
      text = lines.join('\n\n');
    const end = durations[i]! * 1000,
      cut = Math.round(end * 0.4);
    const material = runtime.app.createMaterial({
      title: `Unit ${i}`,
      mediaId: media.id,
      durationMs: end,
      initialText: text,
      initialSegments: lines.map((s, j) => ({
        text: s,
        textStartOffset: j ? lines[0]!.length + 2 : 0,
        textEndOffset: (j ? lines[0]!.length + 2 : 0) + s.length,
        timeStartMs: j ? cut : 0,
        timeEndMs: j ? end : cut,
        alignmentStatus: 'manual',
      })),
    });
    runtime.app.publishRevision(material.revision!.id, material.revision!.version);
    const exercise = runtime.app.createExerciseDraft({
      materialId: material.material.id,
      materialRevisionId: material.revision!.id,
      title: 'Exercise',
      segmentIds: material.segments.map((s) => s.id),
      blanks: material.segments.map((s) => ({ segmentId: s.id, startOffset: 8, endOffset: 13 })),
    });
    runtime.app.publishExerciseVersion(
      exercise.exerciseVersion.id,
      exercise.exerciseVersion.version,
    );
    add(`Unit ${i}`, parent, 'unit', {
      materialRevisionId: material.revision!.id,
      exerciseVersionId: exercise.exerciseVersion.id,
    });
    runtime.store.run(
      (state) =>
        saveTranslation(
          state,
          material.revision!.id,
          material.segments[0]!.id,
          `人工译文${i}`,
          i % 2 ? 'subtitle' : 'user',
          null,
          new Date().toISOString(),
        ),
      { aggregate: 'revision', id: material.revision!.id },
    );
  }
  const unitIds = shelf.entries.filter((e) => e.kind === 'unit').map((e) => e.id);
  const base: ShelfExportOptions = {
    rootEntryId: null,
    entryIds: unitIds,
    mode: 'cloze',
    missingExercise: 'sentence',
    split: { kind: 'unit', maxMinutes: null },
    audio: {
      pauseSeconds: 0.25,
      repeat: 2,
      speed: 1.25,
      includeOriginal: true,
      sentenceClips: true,
    },
    document: { format: 'docx', title: 'Acceptance', answers: 'appendix', includeTranscript: true },
    translation: { include: 'answers', layout: 'columns', missing: 'blank' },
  };
  const cases: Array<{ name: string; options: ShelfExportOptions; expectedParts?: number }> = [];
  for (const maxMinutes of [null, 0.1]) {
    cases.push({
      name: `unit-${maxMinutes}`,
      options: { ...base, split: { kind: 'unit', maxMinutes } },
      ...(maxMinutes === null ? { expectedParts: 8 } : {}),
    });
    for (const level of [1, 2, 3, 'deepest'] as const)
      cases.push({
        name: `section-${level}-${maxMinutes}`,
        options: { ...base, split: { kind: 'section', level, maxMinutes } },
        ...(maxMinutes === null ? { expectedParts: level === 1 ? 2 : level === 2 ? 4 : 8 } : {}),
      });
  }
  for (const crossSections of [true, false])
    cases.push({
      name: `duration-${crossSections}`,
      options: { ...base, split: { kind: 'duration', targetMinutes: 0.2, crossSections } },
    });
  for (const include of ['none', 'answers', 'handout'] as const)
    for (const layout of ['interleaved', 'columns'] as const)
      for (const missing of ['blank', 'model'] as const)
        cases.push({
          name: `translation-${include}-${layout}-${missing}`,
          options: { ...base, translation: { include, layout, missing } },
        });
  for (const mode of ['after_each', 'separate'] as const)
    cases.push({
      name: `answer-${mode}`,
      options: { ...base, document: { ...base.document, answers: mode } },
    });
  for (const item of cases) {
    const start = performance.now();
    let modelCalls = 0;
    for (const revisionId of [
      ...new Set(
        shelf.entries.flatMap((entry) =>
          entry.materialRevisionId ? [entry.materialRevisionId] : [],
        ),
      ),
    ])
      runtime.store.run(
        (state) => {
          state.translations = state.translations?.filter((t) => t.source !== 'model');
        },
        { aggregate: 'revision', id: revisionId },
      );
    const { plan, parts } = planShelfExport(runtime, shelf.shelf.id, item.options);
    if (item.expectedParts)
      check(
        parts.length === item.expectedParts,
        `${item.name}: grouping ${parts.length} != ${item.expectedParts}`,
      );
    check(parts.flatMap((p) => p.sentences).length === 16, 'Missing/duplicate sentences');
    const exportId = randomUUID(),
      job = runtime.jobs.enqueue('library_export', { shelfId: shelf.shelf.id, exportId });
    const record: StoredExport = {
      id: exportId,
      shelfId: shelf.shelf.id,
      jobId: job.id,
      status: 'queued',
      title: item.name,
      createdAt: new Date().toISOString(),
      completedAt: null,
      fileName: null,
      sizeBytes: null,
      partCount: parts.length,
      error: null,
      options: item.options,
      parts,
      warnings: plan.warnings,
    };
    runtime.store.put('exports', exportId, record);
    const runner = new JobRunner(runtime, {
      ...defaultAdapters(runtime.dir),
      text: () => ({
        kind: 'text',
        generateStructured: async (request) => {
          modelCalls++;
          return {
            data: { text: '模型译文' + JSON.parse(request.input).target },
            model: 'fixture',
            responseId: null,
            finishReason: 'stop',
            usage: null,
          };
        },
      }),
    });
    const done = await runAuditTask(runtime, runner, job.id);
    check(done.status === 'succeeded', `${item.name}: ${done.error}`);
    const zip = await JSZip.loadAsync(
      await readFile(join(runtime.dir, 'exports', exportId + '.zip')),
    );
    const destination = join(root, item.name);
    await mkdir(destination, { recursive: true });
    await writeFile(
      join(destination, 'export.zip'),
      await readFile(join(runtime.dir, 'exports', exportId + '.zip')),
    );
    await writeFile(join(destination, 'plan.json'), JSON.stringify(plan, null, 2));
    const docx = await JSZip.loadAsync(await zip.file('讲义.docx')!.async('nodebuffer'));
    const xml = await docx.file('word/document.xml')!.async('string');
    const doc = new JSDOM(xml, { contentType: 'application/xml' }).window.document;
    const texts = [...doc.getElementsByTagName('w:t')].map((e) => e.textContent ?? '');
    const headings = [...doc.getElementsByTagName('w:p')]
      .filter((p) => p.getElementsByTagName('w:pStyle')[0]?.getAttribute('w:val') === 'Heading1')
      .map((p) => p.textContent);
    check(
      headings.filter((s) => /^第 \d+ 次 ·/.test(s ?? '') && !s?.endsWith(' · 答案')).length ===
        parts.length,
      'Document part heading count',
    );
    const appendix = texts.indexOf('答案');
    if (item.options.document.answers === 'appendix')
      check(appendix > texts.findLastIndex((t) => t.includes('配套音频：')), 'Answers not at end');
    if (item.options.document.answers === 'separate')
      check(Boolean(zip.file('答案.docx')), 'Separate answer file missing');
    let translationTexts = texts;
    let tableCount = doc.getElementsByTagName('w:tbl').length;
    if (item.options.document.answers === 'separate') {
      const answerZip = await JSZip.loadAsync(await zip.file('答案.docx')!.async('nodebuffer'));
      const answerDoc = new JSDOM(await answerZip.file('word/document.xml')!.async('string'), {
        contentType: 'application/xml',
      }).window.document;
      translationTexts = [
        ...texts,
        ...[...answerDoc.getElementsByTagName('w:t')].map((e) => e.textContent ?? ''),
      ];
      tableCount += answerDoc.getElementsByTagName('w:tbl').length;
      check(
        [...answerDoc.getElementsByTagName('w:t')].some((e) => e.textContent === '答案'),
        'Separate answer content absent',
      );
    }
    check(texts.filter((s) => /（\d+）/.test(s)).length === 16, 'Missing dictation paragraphs');
    await writeFile(join(destination, 'document.xml'), xml);
    const includes = item.options.translation.include;
    check(
      modelCalls === (includes !== 'none' && item.options.translation.missing === 'model' ? 8 : 0),
      `${item.name}: unexpected model calls ${modelCalls}`,
    );
    if (includes === 'none')
      check(
        !translationTexts.some((s) => s.includes('人工译文') || s.includes('模型译文')),
        'Translations leaked with none',
      );
    else {
      check(
        translationTexts.filter((s) => s.includes('人工译文')).length > 0,
        'Existing translations absent',
      );
      if (item.options.document.answers === 'appendix') {
        const handout = texts.slice(0, appendix).some((s) => s.includes('人工译文'));
        check(handout === (includes === 'handout'), 'Translation include placement');
      }
      check(
        tableCount > 0 === (item.options.translation.layout === 'columns'),
        'Translation layout',
      );
    }
    const errors = [];
    for (const part of parts) {
      const audioFile = join(destination, part.audioFileName);
      await writeFile(
        audioFile,
        await zip.file('audio/' + part.audioFileName)!.async('nodebuffer'),
      );
      const actual = await probe(audioFile);
      errors.push({
        part: part.index,
        plannedMs: part.audioDurationMs,
        actualMs: actual,
        errorMs: actual - part.audioDurationMs,
      });
      const original = join(destination, 'original-' + part.index + '.mp3');
      await writeFile(
        original,
        await zip.file('original/' + part.audioFileName)!.async('nodebuffer'),
      );
      check(
        Math.abs((await probe(original)) - part.sourceDurationMs) <= 60,
        'Original cut duration mismatch',
      );
      for (let n = 0; n < part.sentences.length; n++)
        check(
          Boolean(
            zip.file(
              `sentences/${String(part.index).padStart(2, '0')}/${String(n + 1).padStart(3, '0')}.mp3`,
            ),
          ),
          'Sentence clip missing',
        );
    }
    const row = {
      case: item.name,
      parts: parts.length,
      sourceMs: parts.reduce((s, p) => s + p.sourceDurationMs, 0),
      plannedMs: plan.totalAudioMs,
      maxAbsAudioErrorMs: Math.max(...errors.map((r) => Math.abs(r.errorMs))),
      modelCalls,
      elapsedMs: performance.now() - start,
      errors,
      pass: errors.every((r) => Math.abs(r.errorMs) <= 100),
    };
    reports.push(row);
    await writeFile(
      join(root, 'report.json'),
      JSON.stringify({ runtimeDir: runtime.dir, cases: reports }, null, 2),
    );
    console.log(JSON.stringify(row));
  }
  for (const layout of ['columns', 'interleaved'] as const) {
    const start = performance.now();
    const options: ShelfExportOptions = {
      ...base,
      document: { ...base.document, format: 'pdf', answers: 'appendix' },
      translation: { include: 'handout', layout, missing: 'blank' },
    };
    const { plan, parts } = planShelfExport(runtime, shelf.shelf.id, options);
    const exportId = randomUUID(),
      job = runtime.jobs.enqueue('library_export', { shelfId: shelf.shelf.id, exportId });
    runtime.store.put('exports', exportId, {
      id: exportId,
      shelfId: shelf.shelf.id,
      jobId: job.id,
      status: 'queued',
      title: 'PDF ' + layout,
      createdAt: new Date().toISOString(),
      completedAt: null,
      fileName: null,
      sizeBytes: null,
      partCount: parts.length,
      error: null,
      options,
      parts,
      warnings: plan.warnings,
    } satisfies StoredExport);
    const done = await runAuditTask(
      runtime,
      new JobRunner(runtime, defaultAdapters(runtime.dir)),
      job.id,
    );
    check(done.status === 'succeeded', `PDF ${layout}: ${done.error}`);
    const zipBytes = await readFile(join(runtime.dir, 'exports', exportId + '.zip'));
    const zip = await JSZip.loadAsync(zipBytes);
    const pdfBytes = await zip.file('讲义.pdf')!.async('uint8array');
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = pdfjs.getDocument({ data: pdfBytes, disableFontFace: true, useSystemFonts: true });
    const pdf = await task.promise;
    let fullText = '';
    const translationX: number[] = [];
    try {
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i),
          content = await page.getTextContent();
        for (const item of content.items)
          if ('str' in item) {
            fullText += item.str + '\n';
            if (item.str.includes('人工译文')) translationX.push(item.transform[4]!);
          }
      }
    } finally {
      await task.destroy();
    }
    check(
      fullText.includes('人工译文') && fullText.includes('答案'),
      'PDF text or translations missing',
    );
    check(
      fullText.indexOf('\n答案\n') > fullText.lastIndexOf('配套音频'),
      'PDF answers are not in appendix',
    );
    check(translationX.length === 16, 'PDF translations duplicated or omitted');
    check(
      translationX.every((x) => (layout === 'columns' ? x > 250 : x < 100)),
      'PDF translation column placement',
    );
    const destination = join(root, 'pdf-' + layout);
    await mkdir(destination, { recursive: true });
    await writeFile(join(destination, 'export.zip'), zipBytes);
    await writeFile(join(destination, 'extracted.txt'), fullText);
    const errors = [];
    for (const part of parts) {
      const file = join(destination, part.audioFileName);
      await writeFile(file, await zip.file('audio/' + part.audioFileName)!.async('nodebuffer'));
      errors.push((await probe(file)) - part.audioDurationMs);
    }
    const row = {
      case: 'pdf-' + layout,
      parts: parts.length,
      maxAbsAudioErrorMs: Math.max(...errors.map(Math.abs)),
      modelCalls: 0,
      elapsedMs: performance.now() - start,
      translationX,
      pass: errors.every((x) => Math.abs(x) <= 100),
    };
    reports.push(row);
    await writeFile(
      join(root, 'report.json'),
      JSON.stringify({ runtimeDir: runtime.dir, cases: reports }, null, 2),
    );
    console.log(JSON.stringify(row));
  }
  const protectedTranslations = runtime.store
    .read({
      aggregate: 'revisions',
      ids: shelf.entries.flatMap((entry) =>
        entry.materialRevisionId ? [entry.materialRevisionId] : [],
      ),
    })
    .translations!.filter((t) => t.source === 'user' || t.source === 'subtitle');
  check(
    protectedTranslations.length === 8 &&
      protectedTranslations.every((t) => /^人工译文[0-7]$/.test(t.text) && t.version === 1),
    'Existing user/subtitle translations were overwritten',
  );
  check(
    reports.every((r) => (r as { pass: boolean }).pass),
    'One or more export cases failed duration checks',
  );
  await writeFile(
    join(root, 'report.json'),
    JSON.stringify(
      {
        complete: true,
        runtimeDir: runtime.dir,
        levels: 3,
        units: 8,
        sourceDurationMs: 52000,
        audioToleranceMs: 100,
        protectedTranslations: 8,
        cases: reports,
      },
      null,
      2,
    ),
  );
} finally {
  runtime.store.close();
}
