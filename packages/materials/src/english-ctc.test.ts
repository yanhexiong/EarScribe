import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { cacheDirectory } from '@listening/platform';
import * as ctcProcess from './english-ctc-process.js';
import { createDefaultTextParser } from './text-parser.js';
import { createDefaultAudioTextAligner } from './alignment.js';
import {
  createEnglishCtcAligner,
  ensureEnglishCtcModel,
  verifyCtcFile,
  ctcNeedsListeningReview,
  resolveEnglishCtcModel,
  PUBLIC_CTC_REDUCED_SHA256,
  PUBLIC_CTC_FP32_SHA256,
  PUBLIC_CTC_FP32_URL,
  ENGLISH_CTC_SHA256,
} from './english-ctc.js';
const dirs: string[] = [];
// Runtime fixtures use executable POSIX shell wrappers around Node scripts.
const itPosixFixture = it.skipIf(process.platform === 'win32');
beforeEach(async () => {
  const cache = await mkdtemp(join(tmpdir(), 'english-ctc-cache-'));
  dirs.push(cache);
  vi.stubEnv('LISTENING_CACHE_DIR', cache);
  vi.stubEnv('LOCALAPPDATA', cache);
  vi.stubEnv('XDG_CACHE_HOME', cache);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
function mockPythonDependencyProbe() {
  const run = ctcProcess.runCtcProcess;
  vi.spyOn(ctcProcess, 'runCtcProcess').mockImplementation((command, args, input, options) =>
    args[0] === '-c' ? Promise.resolve(undefined) : run(command, args, input, options),
  );
}
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'english-ctc-test-'));
  dirs.push(dir);
  const python = join(dir, 'python');
  await writeFile(
    python,
    `#!/bin/sh\nif [ "$1" = "-c" ]; then exit 0; fi\nexec '${process.execPath}' "$@"\n`,
  );
  await chmod(python, 0o755);
  const document = await createDefaultTextParser().parse({
    format: 'text',
    content: 'Hello world.',
  });
  const input = {
    document,
    audioPath: join(dir, 'unused.wav'),
    audio: { durationMs: 4000, originalOffsetMs: 1000 },
  };
  await writeFile(input.audioPath, 'fixed audio fixture');
  const align = vi.fn((i: typeof input) => createDefaultAudioTextAligner().align(i));
  return { dir, python, input, align };
}
async function writeRuntime(dir: string, name: string, confidence = 0.9, progress = false) {
  const script = join(dir, name);
  await writeFile(
    script,
    `import {writeFile} from 'node:fs/promises';let text='';for await(const c of process.stdin)text+=c;const r=JSON.parse(text);if(r.mode==='prepareEmissions'){await writeFile(r.outputPath,Buffer.from([80,75,3,4,1,2]));${progress ? "console.log(JSON.stringify({progress:'英文声学推理 2/4 个窗口',completed:2,total:4}));" : ''}console.log(JSON.stringify({result:{frameCount:2,sampleCount:64000,inputName:'audio'}}));}else{console.log(JSON.stringify({result:{words:(r.words??[]).map((w,i)=>({...w,startMs:i*400,endMs:i*400+300,confidence:${confidence}}))}}));}`,
  );
  return script;
}
it('downloads a prebuilt ONNX atomically and reuses only a verified cache without exporting', async () => {
  const { dir } = await setup();
  const download = vi.fn(async (_url?: string, _init?: RequestInit) => new Response('model'));
  const progress = vi.fn();
  const options = {
    cacheDir: dir,
    modelUrl: 'https://example.org/model.onnx',
    fetch: download as typeof fetch,
    modelSha256: hash('model'),
  };
  const path = await ensureEnglishCtcModel(options, undefined, progress);
  expect(await readFile(path, 'utf8')).toBe('model');
  expect(progress).toHaveBeenCalledWith('英文 CTC 模型已就绪');
  expect(await ensureEnglishCtcModel(options)).toBe(path);
  expect(download).toHaveBeenCalledTimes(1);
  expect((await readdir(dir)).some((n) => n.startsWith('.download-'))).toBe(false);
});
itPosixFixture.each(['download', 'checksum', 'dependency'])(
  'falls back with explicit warning on %s failure',
  async (kind) => {
    const { dir, python, input, align } = await setup();
    if (kind === 'checksum') await writeFile(join(dir, 'english-ctc.int8.onnx'), 'broken');
    const adapter = createEnglishCtcAligner({
      dataDir: dir,
      cacheDir: dir,
      python: kind === 'dependency' ? join(dir, 'missing') : python,
      modelUrl: 'https://example.org/model.onnx',
      modelSha256: hash('model'),
      fetch: vi.fn(async () => new Response('', { status: 503 })) as typeof fetch,
      fallback: { align },
      crossCheck: false,
    });
    const result = await adapter.align(input);
    expect(align).toHaveBeenCalledTimes(1);
    expect(result.warnings.at(-1)).toMatchObject({ code: 'english_ctc_fallback' });
    expect(result.warnings.at(-1)!.message).toContain(
      kind === 'checksum' ? 'SHA256' : kind === 'download' ? '503' : '运行环境缺失',
    );
  },
);
itPosixFixture(
  'maps clip offsets and source words, and flags DTW disagreement without replacing CTC time',
  async () => {
    const { dir, python, input, align } = await setup();
    input.document = await createDefaultTextParser().parse({
      format: 'text',
      content: 'Alice / Bob\nHello world.',
    });
    await writeFile(join(dir, 'english-ctc.int8.onnx'), 'model');
    const script = await writeRuntime(dir, 'runtime.mjs');
    align.mockImplementation(async (i) => {
      const r = await createDefaultAudioTextAligner().align(i);
      r.segments.forEach((s) => {
        s.timeStartMs = 2000;
        s.timeEndMs = 3000;
      });
      return r;
    });
    const result = await createEnglishCtcAligner({
      dataDir: dir,
      cacheDir: dir,
      modelSha256: hash('model'),
      python,
      scriptPath: script,
      fallback: { align },
      crossCheck: true,
    }).align(input);
    expect(result.segments[0]).toMatchObject({ timeStartMs: 1000, timeEndMs: 1700 });
    expect(result.provider).toBe('wav2vec2-base-960h-onnx-int8-v2-' + hash('model').slice(0, 12));
    expect(result.modelSha256).toBe(hash('model'));
    expect(result.words[1]).toMatchObject({
      sourceStartOffset: 18,
      sourceEndOffset: 23,
      timeStartMs: 1400,
    });
    expect(result.segments[0]!.evidence).toContain('listening_review_recommended');
    expect(ctcNeedsListeningReview(0.9, 500)).toBe(false);
    expect(ctcNeedsListeningReview(0.0003, 0)).toBe(true);
  },
);
itPosixFixture(
  'aligns a partial document against absolute full-track emission frames',
  async () => {
    const { dir, python, input } = await setup();
    const fullTrack = join(dir, 'full-track.wav');
    await writeFile(fullTrack, 'fixed audio fixture');
    await writeFile(join(dir, 'english-ctc.int8.onnx'), 'model');
    const script = join(dir, 'range-runtime.mjs');
    await writeFile(
      script,
      `import {writeFile} from 'node:fs/promises';let text='';for await(const c of process.stdin)text+=c;const r=JSON.parse(text);if(r.mode==='prepareEmissions'){await writeFile(r.outputPath,Buffer.from([80,75,3,4,1,2]));console.log(JSON.stringify({result:{frameCount:200,sampleCount:64000,inputName:'audio'}}));}else{console.log(JSON.stringify({result:{words:(r.words??[]).map((w,i)=>({...w,startMs:r.emissionRangeMs.startMs+100+i*400,endMs:r.emissionRangeMs.startMs+400+i*400,confidence:0.9}))}}));}`,
    );
    const result = await createEnglishCtcAligner({
      dataDir: dir,
      cacheDir: dir,
      modelSha256: hash('model'),
      python,
      scriptPath: script,
      crossCheck: false,
    }).align({
      ...input,
      emissionsAudioPath: fullTrack,
      emissionRangeMs: { startMs: 2000, endMs: 4000 },
      audio: { ...input.audio, originalOffsetMs: 2000 },
    });
    expect(result.words[0]?.timeStartMs).toBe(2100);
    expect(result.words[0]?.timeEndMs).toBe(2400);
  },
);
itPosixFixture(
  'reuses the verified Python runtime and CTC model for later sentence alignments',
  async () => {
    const { dir, input } = await setup();
    const probeLog = join(dir, 'runtime-probes.txt');
    const python = join(dir, 'probe-python');
    await writeFile(
      python,
      `#!/bin/sh\nif [ "$1" = "-c" ]; then printf probe >> '${probeLog}'; exit 0; fi\nexec '${process.execPath}' "$@"\n`,
    );
    await chmod(python, 0o755);
    await writeFile(join(dir, 'english-ctc.int8.onnx'), 'model');
    const script = await writeRuntime(dir, 'cached-runtime.mjs');
    const aligner = createEnglishCtcAligner({
      dataDir: dir,
      cacheDir: dir,
      modelSha256: hash('model'),
      python,
      scriptPath: script,
      crossCheck: false,
    });
    await aligner.align(input);
    await aligner.align(input);
    expect(await readFile(probeLog, 'utf8')).toBe('probe');
  },
);
itPosixFixture('cancellation kills runtime work and does not launch fallback', async () => {
  const { dir, python, input, align } = await setup();
  await writeFile(join(dir, 'english-ctc.int8.onnx'), 'model');
  const script = join(dir, 'waiting.mjs');
  await writeFile(
    script,
    "console.log(JSON.stringify({progress:'waiting'}));setInterval(()=>{},1000);",
  );
  const controller = new AbortController();
  await expect(
    createEnglishCtcAligner({
      dataDir: dir,
      cacheDir: dir,
      modelSha256: hash('model'),
      python,
      scriptPath: script,
      fallback: { align },
    }).align({
      ...input,
      signal: controller.signal,
      onProgress: (p) => {
        if (p.label === 'waiting') controller.abort();
      },
    }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(align).not.toHaveBeenCalled();
});
it('cancellation during download removes partial files and never publishes a model', async () => {
  const { dir } = await setup();
  const controller = new AbortController();
  const download = vi.fn(async () => {
    controller.abort();
    return new Response('partial');
  });
  await expect(
    ensureEnglishCtcModel(
      {
        cacheDir: dir,
        modelUrl: 'https://example.org/model.onnx',
        modelSha256: hash('model'),
        fetch: download as typeof fetch,
      },
      controller.signal,
    ),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect((await readdir(dir)).filter((n) => n.includes('download') || n.endsWith('.onnx'))).toEqual(
    [],
  );
  await expect(verifyCtcFile(join(dir, 'missing'), hash(''))).rejects.toThrow();
});

itPosixFixture('missing modules explain how to install the in-app local runtime', async () => {
  const { dir, python, input, align } = await setup();
  await writeFile(
    python,
    '#!/bin/sh\necho "ModuleNotFoundError: No module named onnxruntime" >&2\nexit 1\n',
  );
  const result = await createEnglishCtcAligner({ dataDir: dir, python, fallback: { align } }).align(
    input,
  );
  expect(result.warnings.at(-1)?.message).toContain('在应用中安装本地运行环境');
});
it('interrupted downloads and checksum mismatches remove partial files', async () => {
  for (const corrupted of [false, true]) {
    const { dir } = await setup();
    const fetcher = async () =>
      new Response(
        corrupted
          ? 'bad model'
          : new ReadableStream({
              start(c) {
                c.enqueue(new TextEncoder().encode('partial'));
                c.error(new Error('network interrupted'));
              },
            }),
      );
    await expect(
      ensureEnglishCtcModel({
        cacheDir: dir,
        modelUrl: 'https://example.org/model.onnx',
        modelSha256: hash('model'),
        fetch: fetcher as typeof fetch,
      }),
    ).rejects.toThrow();
    expect(
      (await readdir(dir)).filter((n) => n.includes('download') || n.endsWith('.onnx')),
    ).toEqual([]);
  }
});
it('rewrites pinned Hugging Face downloads to HF_ENDPOINT and retains SHA verification', async () => {
  const { dir } = await setup();
  vi.stubEnv('HF_ENDPOINT', 'https://hf-mirror.com');
  try {
    const download = vi.fn(async (_url?: string, _init?: RequestInit) => new Response('model'));
    await ensureEnglishCtcModel({
      cacheDir: dir,
      modelUrl: 'https://huggingface.co/owner/model/resolve/commit/model.onnx',
      modelSha256: hash('model'),
      fetch: download as typeof fetch,
    });
    expect(download.mock.calls[0]?.[0]).toBe(
      'https://hf-mirror.com/owner/model/resolve/commit/model.onnx',
    );
  } finally {
    vi.unstubAllEnvs();
  }
});
itPosixFixture(
  'does not run the expensive diagnostic DTW by default after successful CTC',
  async () => {
    const { dir, python, input, align } = await setup();
    await writeFile(join(dir, 'english-ctc.int8.onnx'), 'model');
    const script = await writeRuntime(dir, 'runtime.mjs', 0.0004);
    const r = await createEnglishCtcAligner({
      dataDir: dir,
      cacheDir: dir,
      modelSha256: hash('model'),
      python,
      scriptPath: script,
      fallback: { align },
    }).align(input);
    expect(align).not.toHaveBeenCalled();
    expect(r.segments[0]?.evidence).not.toContain('listening_review_recommended');
    expect(ctcNeedsListeningReview(0.00031, null)).toBe(true);
    expect(ctcNeedsListeningReview(0.00032, null)).toBe(false);
  },
);
it('requires a checksum for custom prebuilt downloads and never invokes an exporter', async () => {
  const { dir } = await setup();
  const fetcher = vi.fn();
  await expect(
    ensureEnglishCtcModel({
      cacheDir: dir,
      modelUrl: 'https://example.org/model.onnx',
      fetch: fetcher,
    }),
  ).rejects.toThrow('SHA256');
  expect(fetcher).not.toHaveBeenCalled();
});
it('cancels a stalled download reader and removes incomplete bytes', async () => {
  const { dir } = await setup();
  const controller = new AbortController();
  const cancelled = vi.fn();
  const fetcher = async () =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array([1]));
          setTimeout(() => controller.abort(), 20);
        },
        cancel: cancelled,
      }),
    );
  await expect(
    ensureEnglishCtcModel(
      {
        cacheDir: dir,
        modelUrl: 'https://example.org/model.onnx',
        modelSha256: hash('model'),
        fetch: fetcher as typeof fetch,
      },
      controller.signal,
    ),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(cancelled).toHaveBeenCalled();
  expect((await readdir(dir)).filter((n) => n.includes('download') || n.endsWith('.onnx'))).toEqual(
    [],
  );
});
it('prepares public fp32 with a verified local quantizer and retains only int8', async () => {
  const { dir } = await setup();
  const script = join(dir, 'quantize.mjs');
  await writeFile(
    script,
    "import {writeFileSync} from 'node:fs';writeFileSync(process.argv.at(-1),'model');",
  );
  const model = await ensureEnglishCtcModel({
    cacheDir: dir,
    prepareFromPublicFp32: true,
    availableMemoryBytes: () => 4 * 1024 ** 3,
    sourceSha256: hash('fp32'),
    modelSha256: hash('model'),
    quantizePython: process.execPath,
    quantizeScript: script,
    fetch: vi.fn(async () => new Response('fp32')) as typeof fetch,
  });
  expect(await readFile(model, 'utf8')).toBe('model');
  expect((await readdir(dir)).filter((p) => p.includes('download') || p === 'source.onnx')).toEqual(
    [],
  );
});
it.each(['source checksum', 'quantizer', 'output checksum', 'interrupted download'])(
  'public preparation falls back to DTW with a warning on %s failure',
  async (kind) => {
    mockPythonDependencyProbe();
    const { dir, python, input, align } = await setup();
    const script = join(dir, 'quantize.mjs');
    await writeFile(
      script,
      kind === 'quantizer'
        ? "process.stderr.write('quantization failed');process.exit(1);"
        : "import {writeFileSync} from 'node:fs';writeFileSync(process.argv.at(-1),'wrong');",
    );
    const result = await createEnglishCtcAligner({
      dataDir: dir,
      cacheDir: dir,
      python,
      prepareFromPublicFp32: true,
      availableMemoryBytes: () => 4 * 1024 ** 3,
      sourceSha256: hash(kind === 'source checksum' ? 'different' : 'fp32'),
      modelSha256: hash('model'),
      quantizePython: process.execPath,
      quantizeScript: script,
      fetch: vi.fn(async () => {
        if (kind === 'interrupted download') throw new Error('network interrupted');
        return new Response('fp32');
      }) as typeof fetch,
      fallback: { align },
    }).align(input);
    expect(align).toHaveBeenCalledTimes(1);
    expect(result.warnings.at(-1)?.code).toBe('english_ctc_fallback');
    expect(result.warnings.at(-1)?.message).toMatch(
      kind.includes('checksum')
        ? /SHA256/
        : kind === 'quantizer'
          ? /quantization failed/
          : /network interrupted/,
    );
    expect(
      (await readdir(dir)).filter((p) => p.includes('download') || p.endsWith('.onnx')),
    ).toEqual([]);
  },
);
itPosixFixture(
  'cancels local quantization, deletes fp32 and partial output, and never starts DTW after cancellation',
  async () => {
    const { dir, python, input, align } = await setup();
    const controller = new AbortController();
    const script = join(dir, 'quantize.mjs');
    await writeFile(
      script,
      "console.log(JSON.stringify({progress:'quantizing'}));setInterval(()=>{},1000);",
    );
    await expect(
      createEnglishCtcAligner({
        dataDir: dir,
        cacheDir: dir,
        python,
        prepareFromPublicFp32: true,
        availableMemoryBytes: () => 4 * 1024 ** 3,
        sourceSha256: hash('fp32'),
        modelSha256: hash('model'),
        quantizePython: process.execPath,
        quantizeScript: script,
        fetch: vi.fn(async () => new Response('fp32')) as typeof fetch,
        fallback: { align },
      }).align({
        ...input,
        signal: controller.signal,
        onProgress: (p) => {
          if (p.label === 'quantizing') controller.abort();
        },
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(align).not.toHaveBeenCalled();
    expect(
      (await readdir(dir)).filter((p) => p.includes('download') || p.endsWith('.onnx')),
    ).toEqual([]);
  },
);
itPosixFixture(
  'falls back when the quantization subprocess cancels while the enclosing task is still active',
  async () => {
    const { dir, python, input, align } = await setup();
    const script = join(dir, 'quantize-cancel.mjs');
    await writeFile(script, "process.stderr.write('quantizer cancelled');process.exit(130);");
    const r = await createEnglishCtcAligner({
      dataDir: dir,
      cacheDir: dir,
      python,
      prepareFromPublicFp32: true,
      availableMemoryBytes: () => 4 * 1024 ** 3,
      sourceSha256: hash('fp32'),
      modelSha256: hash('model'),
      quantizePython: process.execPath,
      quantizeScript: script,
      fetch: vi.fn(async () => new Response('fp32')) as typeof fetch,
      fallback: { align },
    }).align(input);
    expect(align).toHaveBeenCalledTimes(1);
    expect(r.warnings.at(-1)?.message).toContain('quantizer cancelled');
  },
);

it('defaults to pinned public preparation, but retains the legacy cache and honours overrides', async () => {
  expect(resolveEnglishCtcModel()).toMatchObject({
    prepareFromPublicFp32: true,
    modelSha256: PUBLIC_CTC_REDUCED_SHA256,
  });
  const legacy = join(cacheDirectory(), 'english-ctc-v1');
  await mkdir(legacy, { recursive: true });
  await writeFile(join(legacy, 'english-ctc.int8.onnx'), 'placeholder');
  expect(resolveEnglishCtcModel()).toMatchObject({
    cacheDir: legacy,
    prepareFromPublicFp32: false,
    modelSha256: ENGLISH_CTC_SHA256,
  });
  expect(
    resolveEnglishCtcModel({
      modelUrl: 'https://example.com/model.onnx',
      modelSha256: hash('custom'),
    }),
  ).toMatchObject({ prepareFromPublicFp32: false, modelSha256: hash('custom') });
  await expect(ensureEnglishCtcModel()).rejects.toThrow('SHA256');
});
it('checks available memory before downloading and falls back with an actionable warning', async () => {
  mockPythonDependencyProbe();
  const { dir, python, input, align } = await setup();
  const download = vi.fn();
  const r = await createEnglishCtcAligner({
    dataDir: dir,
    cacheDir: dir,
    python,
    fetch: download,
    availableMemoryBytes: () => 512 * 1048576,
    fallback: { align },
  }).align(input);
  expect(download).not.toHaveBeenCalled();
  expect(align).toHaveBeenCalledOnce();
  expect(r.warnings.at(-1)?.message).toContain('内存不足');
});
it('uses separately calibrated thresholds for the two allowed artifacts', () => {
  expect(ctcNeedsListeningReview(0.0004, null, ENGLISH_CTC_SHA256)).toBe(false);
  expect(ctcNeedsListeningReview(0.0004, null, PUBLIC_CTC_REDUCED_SHA256)).toBe(true);
  expect(ctcNeedsListeningReview(0.0005, null, PUBLIC_CTC_REDUCED_SHA256)).toBe(false);
});

it('rechecks memory after downloading and cleans fp32 before fallback if memory became scarce', async () => {
  mockPythonDependencyProbe();
  const { dir, python, input, align } = await setup();
  const memory = vi
    .fn()
    .mockReturnValueOnce(4 * 1024 ** 3)
    .mockReturnValue(100 * 1048576);
  const r = await createEnglishCtcAligner({
    dataDir: dir,
    cacheDir: dir,
    python,
    prepareFromPublicFp32: true,
    sourceSha256: hash('fp32'),
    modelSha256: hash('model'),
    availableMemoryBytes: memory,
    fetch: vi.fn(async () => new Response('fp32')) as typeof fetch,
    fallback: { align },
  }).align(input);
  expect(memory).toHaveBeenCalledTimes(2);
  expect(r.warnings.at(-1)?.message).toContain('内存不足');
  expect((await readdir(dir)).filter((p) => p.includes('download') || p.endsWith('.onnx'))).toEqual(
    [],
  );
});

itPosixFixture('reports model downloads in bytes and acoustic inference in seconds', async () => {
  const { dir, python, input } = await setup();
  const script = await writeRuntime(dir, 'progress.mjs', 0.9, true);
  const content = 'x'.repeat(5 * 1048576);
  const onProgress = vi.fn();
  await createEnglishCtcAligner({
    dataDir: dir,
    cacheDir: dir,
    python,
    scriptPath: script,
    modelUrl: 'https://example.org/model',
    modelSha256: hash(content),
    fetch: vi.fn(async () => new Response(content)) as typeof fetch,
  }).align({ ...input, onProgress });
  expect(onProgress).toHaveBeenCalledWith(
    expect.objectContaining({ completed: content.length, total: undefined, unit: 'bytes' }),
  );
  expect(onProgress).toHaveBeenCalledWith(
    expect.objectContaining({ completed: 2, total: 4, unit: 'count', unitLabel: '窗口' }),
  );
});

itPosixFixture(
  'an unavailable optional onset model preserves CTC output instead of falling back to DTW',
  async () => {
    const { dir, python, input, align } = await setup();
    await writeFile(join(dir, 'english-ctc.int8.onnx'), 'model');
    const script = await writeRuntime(dir, 'onset-failure.mjs', 0.99);
    const result = await createEnglishCtcAligner({
      dataDir: dir,
      cacheDir: dir,
      modelSha256: hash('model'),
      python,
      scriptPath: script,
      fallback: { align },
      vadReview: true,
      fetch: async () => new Response('', { status: 503 }),
    }).align(input);
    expect(result.provider).toContain('wav2vec2');
    expect(align).not.toHaveBeenCalled();
    expect(result.warnings.some((w) => w.code === 'speech_onset_review_unavailable')).toBe(true);
  },
);

it('resumes a partial CTC model only at the server-confirmed offset', async () => {
  const { dir } = await setup();
  const digest = hash('pinned model');
  const part = join(dir, `.ctc-${digest}.part`);
  await writeFile(part, 'pinned ');
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    expect(new Headers(init?.headers).get('range')).toBe('bytes=7-');
    return new Response('model', {
      status: 206,
      headers: { 'content-range': 'bytes 7-11/12' },
    });
  });
  const model = await ensureEnglishCtcModel({
    cacheDir: dir,
    modelUrl: 'https://example.org/model.onnx',
    modelSha256: digest,
    fetch: fetcher,
  });
  expect(await readFile(model, 'utf8')).toBe('pinned model');
  expect(await readdir(dir)).not.toContain(`.ctc-${digest}.part`);
});

it('preserves the existing bytes when a mirror returns the wrong range and restarts for a 200', async () => {
  const { dir } = await setup();
  const digest = hash('pinned model');
  const part = join(dir, `.ctc-${digest}.part`);
  await writeFile(part, 'pinned ');
  const options = {
    cacheDir: dir,
    modelUrl: 'https://example.org/model.onnx',
    modelSha256: digest,
  };
  await expect(
    ensureEnglishCtcModel({
      ...options,
      fetch: async () =>
        new Response('pinned', {
          status: 206,
          headers: { 'content-range': 'bytes 0-5/12' },
        }),
    }),
  ).rejects.toThrow(/无效的断点响应/u);
  expect(await readFile(part, 'utf8')).toBe('pinned ');
  const model = await ensureEnglishCtcModel({
    ...options,
    fetch: async () => new Response('pinned model', { headers: { 'content-length': '12' } }),
  });
  expect(await readFile(model, 'utf8')).toBe('pinned model');
});

it('tries the configured mirror, then pinned official and fallback sources without losing the partial', async () => {
  const { dir } = await setup();
  const part = join(dir, `.ctc-${PUBLIC_CTC_FP32_SHA256}.part`);
  const path = new URL(PUBLIC_CTC_FP32_URL).pathname;
  await writeFile(part, 'seed');
  const sourceOrder = new Set<string>();
  const fallbackRanges = new Set<string>();
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    sourceOrder.add(new URL(String(input)).hostname);
    const range = new Headers(init?.headers).get('range');
    if (range?.endsWith('-')) fallbackRanges.add(range);
    return new Response(null, { status: 503 });
  });
  await expect(
    ensureEnglishCtcModel({
      cacheDir: dir,
      modelUrl: 'https://configured.example.test/custom' + path,
      modelSha256: PUBLIC_CTC_FP32_SHA256,
      fetch: fetcher,
    }),
  ).rejects.toThrow(/所有英文 CTC 下载源均失败/u);
  expect([...sourceOrder]).toEqual(['configured.example.test', 'huggingface.co', 'hf-mirror.com']);
  expect([...fallbackRanges]).toEqual(['bytes=4-']);
  expect(await readFile(part, 'utf8')).toBe('seed');
});
