import { resolveLocalOcrPython } from './local-ocr-environment.js';
import { runTool } from './media.js';

export async function localSpeechConfiguration(signal?: AbortSignal) {
  try {
    const result = await runTool(
      resolveLocalOcrPython(),
      [
        '-c',
        "import importlib.util; print('ready' if importlib.util.find_spec('faster_whisper') else 'missing')",
      ],
      5000,
      signal,
    );
    if (result.trim() === 'ready') return { configured: true, reason: null };
  } catch {
    signal?.throwIfAborted();
  }
  return {
    configured: false,
    reason: '本地语音运行环境未安装。',
  };
}
