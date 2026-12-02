import { afterEach, expect, it, vi } from 'vitest';
import { localSpeechConfiguration } from './local-speech.js';
import { runTool } from './media.js';

vi.mock('./media.js', () => ({ runTool: vi.fn() }));

afterEach(() => vi.resetAllMocks());

it('reports the shared CPU runtime ready when faster-whisper is installed', async () => {
  vi.mocked(runTool).mockResolvedValue('ready');
  const result = await localSpeechConfiguration();
  expect(result).toEqual({
    configured: true,
    reason: null,
  });
  expect(runTool).toHaveBeenCalledWith(
    expect.any(String),
    ['-c', expect.stringContaining("find_spec('faster_whisper')")],
    5000,
    undefined,
  );
});

it('reports a concise missing-runtime reason when the runtime is missing', async () => {
  vi.mocked(runTool).mockRejectedValue(new Error('ENOENT'));
  await expect(localSpeechConfiguration()).resolves.toEqual({
    configured: false,
    reason: '本地语音运行环境未安装。',
  });
});
