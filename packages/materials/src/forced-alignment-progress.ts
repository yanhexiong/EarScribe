export const MAX_ALIGNMENT_STDERR_BYTES = 16 * 1024;

interface ProgressEvent {
  label: string;
  status: 'running' | 'completed';
  durationMs?: number;
}

type ProgressListener = (progress: ProgressEvent) => void;

export function createProgressReporter(onProgress?: ProgressListener): (chunk: Buffer) => void {
  let logBuffer = '';
  let activeLogStage: string | undefined;
  return (chunk) => {
    const text = chunk.toString('utf8');
    logBuffer = (logBuffer + text).slice(-MAX_ALIGNMENT_STDERR_BYTES);
    while (true) {
      if (activeLogStage) {
        const lineEnd = logBuffer.indexOf('\n');
        if (lineEnd < 0) return;
        const timing = logBuffer.slice(0, lineEnd).trim();
        const elapsed = /^(\d+(?:\.\d+)?)ms$/u.exec(timing);
        if (elapsed) {
          try {
            onProgress?.({
              label: activeLogStage,
              status: 'completed',
              durationMs: Number(elapsed[1]),
            });
          } catch {
            // Progress reporting must not interfere with the alignment process.
          }
        }
        activeLogStage = undefined;
        logBuffer = logBuffer.slice(lineEnd + 1);
        continue;
      }
      const marker = logBuffer.indexOf('.. ');
      if (marker < 0) {
        logBuffer = logBuffer.slice(-512);
        return;
      }
      const label = logBuffer.slice(0, marker).split(/\r?\n/u).at(-1)?.trim();
      logBuffer = logBuffer.slice(marker + 3);
      if (!label || label.length > 160) continue;
      activeLogStage = label;
      try {
        onProgress?.({ label, status: 'running' });
      } catch {
        // Progress reporting must not interfere with the alignment process.
      }
    }
  };
}
