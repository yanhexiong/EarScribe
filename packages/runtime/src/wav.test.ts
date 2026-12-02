import { expect, it } from 'vitest';
import { speechWav, speechMp3Frames } from '../../../tests/fixtures/speech-audio.js';
import { concatWavSegments, parseWavDurationMs } from './wav.js';
import { concatMp3Segments, parseMp3DurationMs } from './mp3.js';

it('reads RIFF chunks with odd padding and rejects truncated or invalid WAV', () => {
  const original = speechWav(400);
  const junk = Buffer.from([74, 85, 78, 75, 1, 0, 0, 0, 5, 0]);
  const withJunk = Buffer.concat([original.subarray(0, 36), junk, original.subarray(36)]);
  withJunk.writeUInt32LE(withJunk.length - 8, 4);
  expect(parseWavDurationMs(withJunk)).toBe(400);
  expect(parseWavDurationMs(withJunk.subarray(0, -8))).toBeNull();
  expect(parseWavDurationMs(Buffer.from('not a wav'))).toBeNull();
  original.writeUInt32LE(0xffffffff, 4);
  original.writeUInt32LE(0xffffffff, 40);
  expect(parseWavDurationMs(original)).toBe(400);
});

it('preserves matching PCM samples around a measured 320 ms pause', () => {
  const first = speechWav(400);
  const second = speechWav(600);
  const result = concatWavSegments([first, second]);
  expect(result.ranges).toEqual([
    { startMs: 0, endMs: 400 },
    { startMs: 720, endMs: 1320 },
  ]);
  expect(result.durationMs).toBe(1320);
  expect(parseWavDurationMs(result.wav)).toBe(1320);
  expect(result.wav.subarray(44, first.length)).toEqual(first.subarray(44));
  expect(result.wav.subarray(first.length, 44 + 720 * 16).every((byte) => byte === 0)).toBe(true);
  expect(result.wav.subarray(44 + 720 * 16)).toEqual(second.subarray(44));
});

it('resamples stereo PCM into mono IEEE float while preserving each clip duration', () => {
  const first = speechWav(300, { rate: 16_000, float: true });
  const second = speechWav(400, { rate: 8000, channels: 2 });
  const result = concatWavSegments([first, second], 100);
  expect(result.ranges).toEqual([
    { startMs: 0, endMs: 300 },
    { startMs: 400, endMs: 800 },
  ]);
  expect(parseWavDurationMs(result.wav)).toBe(800);
  expect(result.wav.readUInt16LE(20)).toBe(3);
  expect(result.wav.readUInt16LE(22)).toBe(1);
  expect(result.wav.readUInt32LE(24)).toBe(16_000);
  expect(result.wav.readFloatLE(56 + 6402 * 4)).toBeGreaterThan(0);
});

it('combines MP3 frames with measured ranges and strips per-clip ID3 and Xing headers', () => {
  const first = speechMp3Frames(5);
  first.write('Xing', 36);
  const second = speechMp3Frames(4);
  const id3 = Buffer.from([73, 68, 51, 4, 0, 0, 0, 0, 0, 0]);
  const result = concatMp3Segments([Buffer.concat([id3, first]), Buffer.concat([id3, second])]);
  expect(result.audio.length).toBe(8 * 417);
  expect(result.ranges).toEqual([
    { startMs: 0, endMs: 104 },
    { startMs: 104, endMs: 209 },
  ]);
  expect(parseMp3DurationMs(result.audio)).toBe(result.durationMs);
});
