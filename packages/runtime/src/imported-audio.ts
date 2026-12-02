import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { mediaTool } from './media-tools.js';
import { z } from 'zod';
import { DomainError } from '@listening/domain';
import { runTool } from './media.js';

const audioProbeSchema = z.object({
  streams: z
    .array(
      z
        .object({
          codec_type: z.string().optional(),
          codec_name: z.string().optional(),
        })
        .passthrough(),
    )
    .optional(),
  format: z.object({ duration: z.string().optional() }).passthrough().optional(),
});

export interface PreparedImportedAudio {
  path: string;
  extension: '.mp3' | '.m4a' | '.ogg';
  durationMs: number;
  sourceCodec: string | null;
  mode: 'copy' | 'transcode';
}

export async function prepareImportedAudio(
  dataDir: string,
  inputPath: string,
  signal?: AbortSignal,
  onStart?: (mode: PreparedImportedAudio['mode'], sourceCodec: string | null) => void,
): Promise<PreparedImportedAudio> {
  const probeOutput = await runTool(
    mediaTool('ffprobe', dataDir),
    [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,codec_name:format=duration',
      '-of',
      'json',
      inputPath,
    ],
    120000,
    signal,
  );
  const probe = decodeAudioProbe(JSON.parse(probeOutput));
  if (!probe.codecName) throw new DomainError('validation_error', '文件中没有可用音轨，请更换文件');
  if (!Number.isFinite(probe.durationSeconds) || probe.durationSeconds <= 0)
    throw new DomainError('validation_error', '无法读取有效媒体时长');

  const target = audioTarget(probe.codecName);
  const mode = target ? 'copy' : 'transcode';
  const extension = target?.extension ?? '.mp3';
  const output = join(dataDir, 'tmp', randomUUID() + extension);
  onStart?.(mode, probe.codecName);

  try {
    await mkdir(join(dataDir, 'tmp'), { recursive: true, mode: 0o700 });
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-i',
      inputPath,
      '-vn',
      '-map',
      '0:a:0',
      ...(target
        ? [
            '-c:a',
            'copy',
            ...(target.extension === '.m4a' ? ['-movflags', '+faststart'] : []),
            ...(target.extension === '.ogg' ? ['-f', 'ogg'] : []),
          ]
        : ['-c:a', 'libmp3lame', '-b:a', '128k']),
      '-y',
      output,
    ];
    await runTool(mediaTool('ffmpeg', dataDir), args, 120000, signal);
    return {
      path: output,
      extension,
      durationMs: Math.round(probe.durationSeconds * 1000),
      sourceCodec: probe.codecName,
      mode,
    };
  } catch (error) {
    await rm(output, { force: true });
    throw error;
  }
}

function audioTarget(
  codecName: string,
): { extension: PreparedImportedAudio['extension'] } | undefined {
  if (codecName === 'mp3') return { extension: '.mp3' };
  if (codecName === 'aac') return { extension: '.m4a' };
  if (codecName === 'opus') return { extension: '.ogg' };
  return undefined;
}

function decodeAudioProbe(value: unknown): { codecName: string | null; durationSeconds: number } {
  const parsed = audioProbeSchema.safeParse(value);
  if (!parsed.success) throw new DomainError('validation_error', '无法读取媒体文件信息');
  const audioStream = parsed.data.streams?.find((stream) => stream.codec_type === 'audio');
  const duration = parsed.data.format?.duration;
  return {
    codecName: audioStream?.codec_name ?? null,
    durationSeconds: duration === undefined ? Number.NaN : Number(duration),
  };
}
