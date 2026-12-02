/** CPU comparison with stock Echogarden algorithms; no remote recognition provider. */
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { align } from 'echogarden';
import { ensureRawAudio } from 'echogarden/dist/audio/AudioUtilities.js';
import {
  createAlignmentReferenceUsingEspeak,
  alignUsingDtwWithRecognition,
} from 'echogarden/dist/alignment/SpeechAlignment.js';
import { defaultEspeakOptions } from 'echogarden/dist/synthesis/EspeakTTS.js';
const { values } = parseArgs({
  options: {
    audio: { type: 'string' },
    transcript: { type: 'string' },
    engine: { type: 'string', default: 'dtw-ra' },
    output: { type: 'string' },
    recognition: { type: 'string' },
  },
});
if (
  !values.audio ||
  !values.transcript ||
  !values.output ||
  !['dtw', 'dtw-ra'].includes(values.engine)
)
  throw new Error('--audio WAV --transcript JSON --engine dtw|dtw-ra --output JSON');
const document = JSON.parse(await readFile(values.transcript, 'utf8'));
const transcript = document.sentences.map((s) => s.text).join('\n\n');
const begin = performance.now();
let result;
if (values.recognition) {
  const words = JSON.parse(await readFile(values.recognition, 'utf8')).words;
  const callbacks = { logLevel: 'warning' };
  const source = await ensureRawAudio(values.audio, 16000, 1, callbacks);
  const { referenceRawAudio, referenceTimeline, espeakVoice } =
    await createAlignmentReferenceUsingEspeak(
      transcript,
      'en-us',
      { paragraphBreaks: 'single', whitespace: 'preserve' },
      [],
      false,
      false,
      callbacks,
    );
  const recognition = words
    .filter((w) => w.startMs != null && w.endMs > w.startMs)
    .map((w) => ({
      type: 'word',
      text: w.word,
      startTime: w.startMs / 1000,
      endTime: w.endMs / 1000,
    }));
  const wordTimeline = await alignUsingDtwWithRecognition(
    source,
    referenceRawAudio,
    referenceTimeline,
    recognition,
    ['medium'],
    [Math.ceil(Math.max(60, source.audioChannels[0].length / source.sampleRate / 2))],
    { ...defaultEspeakOptions, voice: espeakVoice, useKlatt: false, insertSeparators: true },
    'dtw',
    callbacks,
  );
  result = { wordTimeline };
} else
  result = await align(
    values.audio,
    transcript,
    {
      engine: values.engine,
      language: 'en',
      crop: false,
      plainText: { paragraphBreaks: 'single', whitespace: 'preserve' },
      recognition: {
        engine: 'whisper',
        whisper: { model: 'base.en', enableGPU: false, threadCount: 4 },
      },
    },
    { logLevel: 'warning' },
  );
await writeFile(
  values.output,
  JSON.stringify(
    {
      engine: values.recognition ? 'dtw-ra-supplied-whisper' : values.engine,
      seconds: (performance.now() - begin) / 1000,
      transcript,
      wordTimeline: result.wordTimeline,
    },
    null,
    2,
  ),
);
