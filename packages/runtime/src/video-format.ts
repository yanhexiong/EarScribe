export interface BrowserVideoOutput {
  extension: '.mp4' | '.webm';
  muxer: 'mp4' | 'webm';
}

export function browserVideoOutput(
  codecName: string | undefined,
  pixelFormat: string | undefined,
): BrowserVideoOutput | undefined {
  if (codecName === 'h264' && ['yuv420p', 'yuvj420p'].includes(pixelFormat ?? ''))
    return { extension: '.mp4', muxer: 'mp4' };

  if (
    ['vp9', 'av1'].includes(codecName ?? '') &&
    ['yuv420p', 'yuv420p10le'].includes(pixelFormat ?? '')
  )
    return { extension: '.webm', muxer: 'webm' };

  return undefined;
}
