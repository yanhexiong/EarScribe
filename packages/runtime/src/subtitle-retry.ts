import { setTimeout as delay } from 'node:timers/promises';
import { ProviderError } from '@listening/providers';

export interface SubtitleRetryEvent {
  retry: number;
  kind: string;
  status: number | null;
  delayMs: number;
}
export function subtitleServiceFailure(status: number | null | undefined): string | null {
  return status != null && status >= 500 && status <= 599
    ? `服务端不可达（HTTP ${status}），可以稍后从断点继续`
    : null;
}
export async function withSubtitleRetry<T>(
  operation: () => Promise<T>,
  options: {
    signal?: AbortSignal;
    onRetry?: (event: SubtitleRetryEvent) => void;
    random?: () => number;
    wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
  } = {},
): Promise<T> {
  let invalidRetries = 0;
  for (let attempt = 0; ; attempt++) {
    options.signal?.throwIfAborted();
    try {
      return await operation();
    } catch (error) {
      options.signal?.throwIfAborted();
      const invalid = error instanceof ProviderError && error.kind === 'invalid_response';
      const transient = error instanceof ProviderError && error.retryable;
      if ((!transient && !invalid) || attempt >= 4 || (invalid && invalidRetries >= 1)) {
        // The batch exhausted its budget. Avoid multiplying it by generic whole-job retries.
        if (error instanceof ProviderError)
          throw new ProviderError(
            error.kind,
            subtitleServiceFailure(error.status) ?? error.message,
            {
              status: error.status,
              retryAfterMs: error.retryAfterMs,
              cause: error,
              retryable: false,
            },
          );
        throw error;
      }
      if (invalid) invalidRetries++;
      const backoff = 2000 * 2 ** attempt * (0.8 + 0.4 * (options.random ?? Math.random)());
      const delayMs = Math.ceil(
        Math.max(backoff, error instanceof ProviderError ? (error.retryAfterMs ?? 0) : 0),
      );
      options.onRetry?.({
        retry: attempt + 1,
        kind: error instanceof ProviderError ? error.kind : 'unknown',
        status: error instanceof ProviderError ? error.status : null,
        delayMs,
      });
      if (options.wait) await options.wait(delayMs, options.signal);
      else await delay(delayMs, undefined, { signal: options.signal });
    }
  }
}
