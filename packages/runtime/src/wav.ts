interface Wave {
  format: Buffer;
  encoding: 1 | 3;
  channels: number;
  sampleRate: number;
  sampleBytes: number;
  blockSize: number;
  data: Buffer;
  frames: number;
}

export interface AudioRange {
  startMs: number;
  endMs: number;
}

export const maximumCombinedAudioBytes = 256 * 1024 * 1024;

function readWave(bytes: Uint8Array): Wave | null {
  const wav = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    wav.length < 12 ||
    wav.toString('ascii', 0, 4) !== 'RIFF' ||
    wav.toString('ascii', 8, 12) !== 'WAVE'
  )
    return null;
  const riffSize = wav.readUInt32LE(4);
  const limit = streamingSize(riffSize) ? wav.length : riffSize + 8;
  if (limit > wav.length || limit < 12) return null;

  let format: Buffer | undefined;
  const dataChunks: Buffer[] = [];
  for (let offset = 12; offset + 8 <= limit;) {
    const name = wav.toString('ascii', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    const length =
      name === 'data' && streamingSize(size) && (size !== 0 || streamingSize(riffSize))
        ? limit - start
        : size;
    const end = start + length;
    if (end > limit) return null;
    if (name === 'fmt ' && !format) format = wav.subarray(start, end);
    if (name === 'data') dataChunks.push(wav.subarray(start, end));
    offset = end + (length % 2);
  }

  if (!format || format.length < 16 || !dataChunks.length) return null;
  let encoding = format.readUInt16LE(0);
  if (encoding === 0xfffe && format.length >= 40) {
    if (
      format.readUInt16LE(16) < 22 ||
      format.toString('hex', 28, 40) !== '00001000800000aa00389b71'
    )
      return null;
    encoding = format.readUInt32LE(24);
  }
  const channels = format.readUInt16LE(2);
  const sampleRate = format.readUInt32LE(4);
  const blockSize = format.readUInt16LE(12);
  const sampleBytes = format.readUInt16LE(14) / 8;
  if (
    (encoding !== 1 && encoding !== 3) ||
    !channels ||
    !sampleRate ||
    blockSize !== channels * sampleBytes ||
    !(encoding === 1 ? [1, 2, 3, 4] : [4, 8]).includes(sampleBytes) ||
    dataChunks.some((chunk) => chunk.length % blockSize !== 0)
  )
    return null;
  const data = dataChunks.length === 1 ? dataChunks[0]! : Buffer.concat(dataChunks);
  if (!data.length) return null;
  return {
    format,
    encoding,
    channels,
    sampleRate,
    blockSize,
    sampleBytes,
    data,
    frames: data.length / blockSize,
  };
}

function streamingSize(size: number): boolean {
  return size === 0 || size === 0x7fffffff || size === 0xffffffff;
}

export function parseWavDurationMs(bytes: Uint8Array): number | null {
  const wave = readWave(bytes);
  return wave ? Math.max(1, Math.round((wave.frames * 1000) / wave.sampleRate)) : null;
}

export function concatWavSegments(
  buffers: readonly Uint8Array[],
  silenceMs = 320,
): { wav: Buffer; ranges: AudioRange[]; durationMs: number } {
  if (!buffers.length || !Number.isFinite(silenceMs) || silenceMs < 0)
    throw new Error('Invalid WAV segments or pause duration');
  const segments = buffers.map((buffer) => {
    const wave = readWave(buffer);
    if (!wave) throw new Error('Invalid PCM or IEEE float WAV segment');
    return wave;
  });
  const target = segments[0]!;
  const frames = segments.map((wave) =>
    Math.max(1, Math.round((wave.frames * target.sampleRate) / wave.sampleRate)),
  );
  const pause = Math.round((silenceMs * target.sampleRate) / 1000);
  const totalFrames = frames.reduce((sum, count) => sum + count, pause * (frames.length - 1));
  const dataSize = totalFrames * target.blockSize;
  const fmtEnd = 20 + target.format.length + (target.format.length % 2);
  const dataStart = fmtEnd + (target.encoding === 3 ? 12 : 0) + 8;
  const size = dataStart + dataSize + (dataSize % 2);
  if (size > maximumCombinedAudioBytes)
    throw new Error('Combined WAV exceeds the audio size limit');

  const wav = Buffer.alloc(size);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(size - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(target.format.length, 16);
  target.format.copy(wav, 20);
  if (target.encoding === 3) {
    wav.write('fact', fmtEnd);
    wav.writeUInt32LE(4, fmtEnd + 4);
    wav.writeUInt32LE(totalFrames, fmtEnd + 8);
  }
  wav.write('data', dataStart - 8);
  wav.writeUInt32LE(dataSize, dataStart - 4);
  if (target.sampleBytes === 1) wav.fill(128, dataStart, dataStart + dataSize);

  let cursor = 0;
  const toMs = (count: number) => Math.round((count * 1000) / target.sampleRate);
  const ranges = segments.map((wave, index) => {
    const count = frames[index]!;
    copyFrames(wave, target, wav, dataStart + cursor * target.blockSize, count);
    const range = { startMs: toMs(cursor), endMs: toMs(cursor + count) };
    cursor += count + pause;
    return range;
  });
  return { wav, ranges, durationMs: toMs(totalFrames) };
}

function copyFrames(source: Wave, target: Wave, output: Buffer, offset: number, count: number) {
  if (
    source.sampleRate === target.sampleRate &&
    source.channels === target.channels &&
    source.encoding === target.encoding &&
    source.sampleBytes === target.sampleBytes
  ) {
    source.data.copy(output, offset);
    return;
  }
  for (let frame = 0; frame < count; frame++) {
    const at = (frame * source.sampleRate) / target.sampleRate;
    const left = Math.min(source.frames - 1, Math.floor(at));
    const right = Math.min(source.frames - 1, left + 1);
    for (let channel = 0; channel < target.channels; channel++) {
      const first = readChannel(source, left, channel, target.channels);
      const second = readChannel(source, right, channel, target.channels);
      writeSample(target, output, offset, first + (second - first) * (at % 1));
      offset += target.sampleBytes;
    }
  }
}

function readChannel(wave: Wave, frame: number, channel: number, targetChannels: number): number {
  if (targetChannels !== 1 || wave.channels === 1)
    return readSample(wave, frame, Math.min(channel, wave.channels - 1));
  let sum = 0;
  for (let index = 0; index < wave.channels; index++) sum += readSample(wave, frame, index);
  return sum / wave.channels;
}

function readSample(wave: Wave, frame: number, channel: number): number {
  const offset = frame * wave.blockSize + channel * wave.sampleBytes;
  if (wave.encoding === 3) {
    const value =
      wave.sampleBytes === 4 ? wave.data.readFloatLE(offset) : wave.data.readDoubleLE(offset);
    return Number.isFinite(value) ? value : 0;
  }
  if (wave.sampleBytes === 1) return (wave.data[offset]! - 128) / 128;
  return wave.data.readIntLE(offset, wave.sampleBytes) / 2 ** (wave.sampleBytes * 8 - 1);
}

function writeSample(wave: Wave, output: Buffer, offset: number, value: number): void {
  if (wave.encoding === 3) {
    if (wave.sampleBytes === 4) output.writeFloatLE(value, offset);
    else output.writeDoubleLE(value, offset);
    return;
  }
  const scale = 2 ** (wave.sampleBytes * 8 - 1);
  const sample = Math.max(-scale, Math.min(scale - 1, Math.round(value * scale)));
  if (wave.sampleBytes === 1) output[offset] = sample + 128;
  else output.writeIntLE(sample, offset, wave.sampleBytes);
}
