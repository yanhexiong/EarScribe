export function speechWav(milliseconds: number, { rate = 8000, channels = 1, float = false } = {}) {
  const sampleBytes = float ? 4 : 2;
  const frames = Math.round((milliseconds * rate) / 1000);
  const audio = Buffer.alloc(44 + frames * channels * sampleBytes);
  audio.write('RIFF', 0);
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(float ? 3 : 1, 20);
  audio.writeUInt16LE(channels, 22);
  audio.writeUInt32LE(rate, 24);
  audio.writeUInt32LE(rate * channels * sampleBytes, 28);
  audio.writeUInt16LE(channels * sampleBytes, 32);
  audio.writeUInt16LE(sampleBytes * 8, 34);
  audio.write('data', 36);
  audio.writeUInt32LE(audio.length - 44, 40);
  // A quiet tone makes it possible to exercise playback and inspect pause samples.
  for (let frame = 0; frame < frames; frame++) {
    const sample = Math.sin((frame * 2 * Math.PI * 440) / rate) / 10;
    for (let channel = 0; channel < channels; channel++) {
      const offset = 44 + (frame * channels + channel) * sampleBytes;
      if (float) audio.writeFloatLE(sample, offset);
      else audio.writeInt16LE(Math.round(sample * 32_767), offset);
    }
  }
  return audio;
}

export function speechMp3Frames(count: number) {
  const frame = Buffer.alloc(417);
  // MPEG-1 Layer III, 128 kbps, 44.1 kHz. The empty frame payload represents silence.
  frame.writeUInt32BE(0xfffb9000);
  return Buffer.concat(Array.from({ length: count }, () => frame));
}
