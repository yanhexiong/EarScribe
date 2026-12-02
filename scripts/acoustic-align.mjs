import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_INPUT_BYTES = 4 * 1024 * 1024;

async function readInput() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.byteLength;
    if (size > MAX_INPUT_BYTES) throw new Error('Alignment request exceeds the input limit.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function validateInput(input) {
  if (
    typeof input !== 'object' ||
    input === null ||
    typeof input.audioPath !== 'string' ||
    !input.audioPath ||
    typeof input.transcript !== 'string' ||
    !input.transcript.trim()
  ) {
    throw new Error('Alignment request requires an audio path and non-empty transcript.');
  }
  if (input.engine !== undefined && input.engine !== 'dtw') {
    throw new Error('Only the local DTW alignment engine is enabled.');
  }
  return input;
}

function compactTimeline(timeline) {
  return timeline.map((entry) => ({
    type: entry.type,
    text: entry.text,
    startTime: entry.startTime,
    endTime: entry.endTime,
    startOffsetUtf16: entry.startOffsetUtf16,
    endOffsetUtf16: entry.endOffsetUtf16,
    confidence: entry.confidence,
  }));
}

try {
  const input = validateInput(await readInput());
  const managed = process.env.LISTENING_DTW_DIRECTORY;
  const useManaged = managed && existsSync(join(managed, 'installed.json'));
  let engine;
  try {
    if (useManaged) {
      const home = join(managed, 'home');
      process.env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME'] = home;
      const entry = createRequire(join(managed, 'package.json')).resolve('echogarden');
      engine = await import(pathToFileURL(entry).href);
    } else if (process.env.LISTENING_DESKTOP !== '1') {
      engine = await import('echogarden');
    }
  } catch {
    // A missing or incomplete optional installation uses the same setup guidance.
  }
  if (!engine) {
    throw new Error(
      '尚未安装 DTW 备用对齐。请在「设置与备份 → 扩展组件与本地依赖」安装，或下载英文 CTC 对齐模型。',
    );
  }
  const { align, setGlobalOption } = engine;
  if (useManaged) {
    // Managed installs include the eSpeak files. An alignment never fetches additional packages.
    setGlobalOption('packageBaseURL', 'file:///');
    setGlobalOption('ffmpegPath', process.env.LISTENING_DTW_FFMPEG);
  }
  setGlobalOption('logLevel', 'info');
  const result = await align(
    input.audioPath,
    input.transcript,
    {
      engine: 'dtw',
      language: input.language ?? 'en',
      crop: false,
      plainText: input.plainText ?? { paragraphBreaks: 'single', whitespace: 'preserve' },
      ...(input.dtw ? { dtw: input.dtw } : {}),
    },
    { logLevel: 'info' },
  );
  process.stdout.write(
    JSON.stringify({
      schemaVersion: 1,
      engine: 'echogarden-3.4.0-dtw',
      language: result.language,
      transcript: result.transcript,
      timeline: compactTimeline(result.timeline),
      wordTimeline: compactTimeline(result.wordTimeline),
    }) + '\n',
  );
} catch (error) {
  const message = error instanceof Error ? error.message : 'Unknown alignment error.';
  process.stderr.write(message.slice(0, 2000) + '\n');
  process.exitCode = 1;
}
