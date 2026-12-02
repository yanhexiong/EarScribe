import { maximumCombinedAudioBytes, type AudioRange } from './wav.js';

const mpeg1Rates = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const mpeg2Rates = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const sampleRates = [44_100, 48_000, 32_000];

function scanMp3(bytes: Uint8Array) {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let start = 0;
  if (data.length >= 10 && data.toString('ascii', 0, 3) === 'ID3') {
    const size = data.subarray(6, 10);
    if (size.some((byte) => byte >= 128)) return null;
    start = 10 + size.reduce((total, byte) => total * 128 + byte, 0);
    if (data[5]! & 0x10) start += 10;
  }
  let offset = start;
  let duration = 0;
  while (offset + 4 <= data.length) {
    const header = data.readUInt32BE(offset);
    const version = (header >>> 19) & 3;
    const layer = (header >>> 17) & 3;
    if (header >>> 21 !== 0x7ff || version === 1 || layer !== 1) break;
    const mpeg1 = version === 3;
    const bitrate = (mpeg1 ? mpeg1Rates : mpeg2Rates)[(header >>> 12) & 15];
    const baseRate = sampleRates[(header >>> 10) & 3];
    if (!bitrate || !baseRate) return null;
    const rate = baseRate / (mpeg1 ? 1 : version === 2 ? 2 : 4);
    const samples = mpeg1 ? 1152 : 576;
    const frameLength = Math.floor((samples * bitrate * 125) / rate) + ((header >>> 9) & 1);
    const end = offset + frameLength;
    if (end > data.length) return null;
    const mono = ((header >>> 6) & 3) === 3;
    const xing =
      offset + 4 + ((header >>> 16) & 1 ? 0 : 2) + (mpeg1 ? (mono ? 17 : 32) : mono ? 9 : 17);
    const infoFrame =
      offset === start &&
      (['Xing', 'Info'].includes(data.toString('ascii', xing, Math.min(xing + 4, end))) ||
        data.toString('ascii', offset + 36, Math.min(offset + 40, end)) === 'VBRI');
    if (infoFrame) start = end;
    else duration += (samples * 1000) / rate;
    offset = end;
  }
  if (
    !duration ||
    (offset !== data.length &&
      !(offset + 128 === data.length && data.toString('ascii', offset, offset + 3) === 'TAG'))
  )
    return null;
  return { frames: data.subarray(start, offset), duration };
}

export function parseMp3DurationMs(bytes: Uint8Array): number | null {
  const audio = scanMp3(bytes);
  return audio ? Math.round(audio.duration) : null;
}

export function concatMp3Segments(buffers: readonly Uint8Array[]): {
  audio: Buffer;
  ranges: AudioRange[];
  durationMs: number;
} {
  if (!buffers.length) throw new Error('Missing MP3 segments');
  let cursor = 0;
  let size = 0;
  const ranges: AudioRange[] = [];
  const frames = buffers.map((buffer) => {
    const segment = scanMp3(buffer);
    if (!segment) throw new Error('Invalid MPEG Layer III audio segment');
    const startMs = Math.round(cursor);
    cursor += segment.duration;
    ranges.push({ startMs, endMs: Math.round(cursor) });
    size += segment.frames.length;
    return segment.frames;
  });
  if (size > maximumCombinedAudioBytes)
    throw new Error('Combined MP3 exceeds the audio size limit');
  return { audio: Buffer.concat(frames, size), ranges, durationMs: Math.round(cursor) };
}
