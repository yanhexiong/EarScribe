import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';

const fixtureHost = 'listening-fixture.example.test';
const articleText = 'The explorers followed the river until they reached an old bridge.';
const require = createRequire(import.meta.url);

// Substitute only the synthetic webpage at the DNS and transport boundaries. The shipped
// preview route, SSRF checks, HTML parser, and production bundle are exercised unchanged.
export async function articleFixtureOptions(directory) {
  const preload = join(directory, 'article-fixture.mjs');
  const html = `<html><head><title>River expedition</title></head><body><nav>Menu</nav>
    <article><p>${articleText.repeat(4)}</p><script>throw new Error('fixture script');</script></article></body></html>`;
  await writeFile(
    preload,
    `import dns from 'node:dns/promises';
import { syncBuiltinESMExports } from 'node:module';
const lookup = dns.lookup.bind(dns);
const fetch = globalThis.fetch;
const host = ${JSON.stringify(fixtureHost)};
dns.lookup = (name, options) => name === host
  ? Promise.resolve([{ address: '93.184.216.34', family: 4 }])
  : lookup(name, options);
syncBuiltinESMExports();
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname === host) return new Response(${JSON.stringify(html)}, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
  if (url.hostname === '127.0.0.1') return fetch(input, init);
  throw new Error('External fetch disabled in the packaged desktop smoke test.');
};
`,
  );
  return `--import=${pathToFileURL(preload).href}`;
}

export async function verifyDesktopCore(base, dataDirectory) {
  assert.equal(new URL(base).hostname, '127.0.0.1');
  const request = (path, init) =>
    fetch(`${base}/api/v1${path}`, { signal: AbortSignal.timeout(20000), ...init });
  async function api(path, init) {
    const response = await request(path, init);
    const payload = await response.json();
    assert.ok(response.ok, `${path} returned ${response.status}: ${JSON.stringify(payload)}`);
    return payload.data;
  }
  async function job(id) {
    for (let retry = 0; retry < 240; retry++) {
      const task = await api(`/jobs/${id}`);
      if (!['queued', 'running'].includes(task.status)) {
        assert.equal(task.status, 'succeeded', JSON.stringify(task));
        return task.output;
      }
      await delay(250);
    }
    assert.fail(`Job timed out: ${id}`);
  }

  assert.equal((await api('/health')).status, 'ok');
  const home = await fetch(`${base}/?platform=windows`);
  assert.equal(home.status, 200);
  const script = (await home.text()).match(/src="(\/assets\/[^\"]+\.js)"/)?.[1];
  assert.ok(script && (await fetch(base + script)).ok);
  const guide = await request('/help/providers?locale=en');
  assert.equal(guide.status, 200);
  assert.match(await guide.text(), /Model provider guide · EarScribe/u);

  const article = await api(
    '/imports/preview',
    post({
      url: `https://${fixtureHost}/river`,
      audioUrl: `https://${fixtureHost}/river.wav`,
    }),
  );
  assert.equal(article.parser, 'readability');
  assert.equal(article.title, 'River expedition');
  assert.equal(article.contentKind, 'webpage');
  assert.equal(article.text, '');
  assert.equal(article.textCharacters, articleText.length * 4);

  for (const [font, expected] of [
    ['latin', 'A bundled PDF text layer.'],
    ['cid', '你好'],
  ]) {
    const pdf = new FormData();
    pdf.set('document', new Blob([makePdf(font)], { type: 'application/pdf' }), `${font}.pdf`);
    const imported = await api('/materials/import', { method: 'POST', body: pdf });
    assert.equal(imported.document.text, expected, `PDF text from ${font} font`);
  }

  const captions = [
    'The morning air is definately cool and still.',
    'Several explorers followed a narrow path through the peaceful forest.',
    'A small boat passed beneath the ancient stone bridge.',
  ];
  const srt = captions
    .map(
      (text, index) =>
        `${index + 1}\n00:00:0${index * 2},000 --> 00:00:0${index * 2 + 2},000\n${text}\n`,
    )
    .join('\n');
  const document = new FormData();
  document.set('title', 'Packaged SRT dictation');
  document.set('document', new Blob([srt]), 'fixtures.srt');
  const imported = await api('/materials/import', { method: 'POST', body: document });
  assert.ok(imported.document.text.includes(captions[2]));
  const revision = `/revisions/${imported.revisionId}`;
  const spelling = await api(`${revision}/spelling-check`);
  assert.equal(spelling.engine, 'nspell-dictionary-en');
  assert.ok(spelling.issues.some((issue) => issue.original === 'definately'));

  const media = new FormData();
  media.set('audio', new Blob([makeWave()], { type: 'audio/wav' }), 'fixture.wav');
  const mediaEndpoint = `/materials/${imported.materialId}/media`;
  const mediaRequest = { method: 'POST', body: media };
  const missing = await request(mediaEndpoint, mediaRequest);
  assert.equal(missing.status, 400);
  const componentError = (await missing.json()).error;
  assert.equal(componentError.details.componentId, 'ffmpeg');
  assert.match(componentError.message, /扩展组件与本地依赖/u);

  // A preexisting managed media installation is sufficient for exercises. Supply real
  // development tools as fixtures without downloading or shipping them in the desktop bundle.
  const tools = join(dataDirectory, 'runtime-components', 'ffmpeg');
  await mkdir(tools, { recursive: true });
  for (const tool of ['ffmpeg', 'ffprobe']) {
    await cp(require(`@${tool}-installer/${tool}`).path, join(tools, `${tool}.exe`));
  }
  await api(mediaEndpoint, mediaRequest);
  const material = await api(`/materials/${imported.materialId}`);
  await api(`${revision}/publish`, post({ expectedVersion: material.revision.version }));
  const generated = await job(
    (
      await api(
        `/materials/${imported.materialId}/generate`,
        post({
          selector: 'evidence',
          useAI: false,
          ratio: 0.3,
        }),
      )
    ).jobId,
  );
  const exercisePath = `/exercises/${generated.exerciseVersionId}`;
  const exercise = await api(exercisePath);
  assert.ok(exercise.blanks.length >= 2);
  await api(`${exercisePath}/publish`, post({ expectedVersion: exercise.exerciseVersion.version }));
  const { session } = await api(
    '/sessions',
    post({ exerciseVersionId: generated.exerciseVersionId }),
  );
  const submission = await api(
    `/sessions/${session.id}/submit`,
    post({
      expectedVersion: session.version,
      submissionId: 'packaged-fixture-submission',
      answersByBlank: Object.fromEntries(
        exercise.blanks.map((blank, index) => [
          blank.id,
          index === 0 ? 'incorrect fixture' : blank.answer,
        ]),
      ),
    }),
  );
  assert.equal(submission.session.status, 'completed');
  const score = (key) => submission.attempts.reduce((total, attempt) => total + attempt[key], 0);
  assert.equal(score('correctBlankCount'), exercise.blanks.length - 1);
  assert.equal(score('wrongBlankCount'), 1);

  const { shelf } = await api('/bookshelves', post({ title: 'Packaged fixtures', kind: 'book' }));
  const { entries } = await api(
    `/bookshelves/${shelf.id}/entries`,
    post({
      title: 'River unit',
      kind: 'unit',
      expectedVersion: shelf.version,
      materialRevisionId: imported.revisionId,
      exerciseVersionId: generated.exerciseVersionId,
    }),
  );
  const exportJob = await api(
    `/bookshelves/${shelf.id}/exports`,
    post({
      entryIds: [entries[0].id],
      mode: 'sentence',
      missingExercise: 'sentence',
      split: { kind: 'unit', maxMinutes: null },
      audio: {
        enabled: false,
        pauseSeconds: 0,
        repeat: 1,
        speed: 1,
        includeOriginal: false,
        sentenceClips: false,
      },
      document: {
        format: 'docx',
        title: 'Offline handout',
        answers: 'appendix',
        includeTranscript: true,
      },
      translation: { include: 'none', missing: 'blank', layout: 'interleaved' },
    }),
  );
  await job(exportJob.jobId);
  const handout = await request(`/exports/${exportJob.id}/download`);
  assert.equal(handout.status, 200);
  const archive = await JSZip.loadAsync(await handout.arrayBuffer());
  assert.ok(archive.file('讲义.docx'));
  const docx = await JSZip.loadAsync(await archive.file('讲义.docx').async('uint8array'));
  assert.ok(docx.file('word/document.xml'));

  const originalRate = (await api('/settings')).preferences.playbackRate;
  await job((await api('/backups', post({}))).jobId);
  const [backup] = await api('/backups');
  const downloaded = await request(`/backups/${backup.id}/download`);
  assert.equal(downloaded.status, 200);
  const backupZip = await downloaded.blob();
  const modifiedRate = originalRate === 1.5 ? 1 : 1.5;
  await api('/settings', {
    ...post({ preferences: { playbackRate: modifiedRate } }),
    method: 'PATCH',
  });
  assert.equal((await api('/settings')).preferences.playbackRate, modifiedRate);
  const restore = new FormData();
  restore.set('file', backupZip, 'fixture-backup.zip');
  const validated = await api('/restores/validate', { method: 'POST', body: restore });
  assert.equal(validated.valid, true);
  await api(`/restores/${validated.restoreId}/apply`, post({}));
  assert.equal((await api('/settings')).preferences.playbackRate, originalRate);
  assert.equal((await api(`/sessions/${session.id}`)).session.status, 'completed');
  return {
    article: article.parser,
    pdf: ['latin', 'cid-cmap'],
    spelling: spelling.engine,
    srt: true,
    clozeBlanks: exercise.blanks.length,
    correct: score('correctBlankCount'),
    wrong: 1,
    ffmpegGate: componentError.details.componentId,
    docx: true,
    backupRestored: true,
  };
}

async function smokeBundle(source) {
  const scratch = await mkdtemp(join(tmpdir(), 'listening-static-smoke-'));
  const backend = join(scratch, 'listening-backend');
  const data = join(scratch, 'data');
  let child;
  let exited;
  let success = false;
  try {
    await cp(source, backend, { recursive: true });
    const files = await readdir(backend, { recursive: true });
    assert.ok(!files.some((file) => /(?:^|[\\/])node_modules(?:[\\/]|$)/.test(file)));
    assert.deepEqual((await readdir(join(backend, 'dist'))).sort(), ['server.js', 'worker.js']);
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !/^(LISTENING_|NODE_(?:OPTIONS|PATH)$|PATH$)/i.test(key),
      ),
    );
    child = spawn(join(backend, 'node.exe'), [join(backend, 'dist/server.js')], {
      cwd: scratch,
      windowsHide: true,
      env: {
        ...env,
        PATH: join(env.SystemRoot, 'System32'),
        NODE_OPTIONS: await articleFixtureOptions(scratch),
        LISTENING_DATA_DIR: data,
        LISTENING_EXTENSIONS_DIR: join(scratch, 'extensions'),
        LISTENING_DESKTOP_CONFIG_DIR: join(scratch, 'config'),
        LISTENING_CACHE_DIR: join(scratch, 'cache'),
        LISTENING_DESKTOP: '1',
        LISTENING_HOST: '127.0.0.1',
        LISTENING_PORT: '0',
        LISTENING_CONTROL_STDIO: '1',
        LISTENING_CONTROL_WAIT_FOR_START: '1',
        LISTENING_WORKER_MODE: 'on-demand',
        LISTENING_WORKER_IDLE_MS: '2500',
      },
    });
    exited = once(child, 'exit');
    child.stdin.on('error', () => {});
    child.stderr.pipe(process.stderr, { end: false });
    const ready = new Promise((resolve) => {
      createInterface({ input: child.stdout }).on('line', (line) => {
        if (line.startsWith('{"type":"listening-server-ready"')) resolve(JSON.parse(line));
        else console.log(line);
      });
    });
    child.stdin.write('{"type":"listening-start","protocol":1}\n');
    const message = await Promise.race([
      ready,
      exited.then(() => null),
      delay(20000, null, { ref: false }),
    ]);
    assert.equal(message?.host, '127.0.0.1', 'Desktop backend did not start on loopback');
    const done = await verifyDesktopCore(`http://127.0.0.1:${message.port}`, data);
    const optional = spawnSync(join(backend, 'node.exe'), ['scripts/acoustic-align.mjs'], {
      cwd: backend,
      env: { ...env, LISTENING_DESKTOP: '1' },
      windowsHide: true,
      timeout: 10000,
      input: '{"audioPath":"fixture.wav","transcript":"Fixture"}',
      encoding: 'utf8',
    });
    assert.equal(optional.status, 1);
    assert.match(optional.stderr, /尚未安装 DTW 备用对齐/u);
    console.log(JSON.stringify({ ...done, dtwGate: true }));
    success = true;
  } finally {
    try {
      if (child && exited) {
        child.stdin.end('{"type":"listening-shutdown","protocol":1}\n');
        const status = await Promise.race([exited, delay(20000, null, { ref: false })]);
        if (!status) {
          child.kill();
          await exited;
        }
        if (success) assert.equal(status?.[0], 0, 'Packaged server did not shut down gracefully');
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
}

function post(value) {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(value),
  };
}

function makeWave() {
  const length = 6 * 16000 * 2;
  const wave = Buffer.alloc(44 + length);
  wave.write('RIFF', 0);
  wave.writeUInt32LE(length + 36, 4);
  wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(16000, 24);
  wave.writeUInt32LE(32000, 28);
  wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34);
  wave.write('data', 36);
  wave.writeUInt32LE(length, 40);
  return wave;
}

function makePdf(font) {
  const text = font === 'cid' ? '<4F60597D>' : '(A bundled PDF text layer.)';
  const stream = `BT /F1 18 Tf 72 720 Td ${text} Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  if (font === 'cid') {
    // This Type0 font has no ToUnicode stream; PDF.js must use the packaged CMaps.
    objects.push(
      '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [6 0 R] >>',
      '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /FontDescriptor 7 0 R /DW 1000 >>',
      '<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 93 >>',
    );
  } else objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let pdf = '%PDF-1.4\n';
  let xref = '0000000000 65535 f \n';
  for (const [index, object] of objects.entries()) {
    xref += `${String(pdf.length).padStart(10, '0')} 00000 n \n`;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const end = pdf.length;
  const size = objects.length + 1;
  pdf += `xref\n0 ${size}\n${xref}trailer\n<< /Root 1 0 R /Size ${size} >>\nstartxref\n${end}\n%%EOF\n`;
  return pdf;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await smokeBundle(
    resolve(process.argv[2] ?? 'artifacts/windows-tauri/earscribe-portable/listening-backend'),
  );
}
