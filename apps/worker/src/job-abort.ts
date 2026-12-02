/** Cancel an in-flight provider request when its owning job is no longer active. */
export async function withJobAbort<T>(
  assertActive: () => void,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  assertActive();
  const timer = setInterval(() => {
    try {
      assertActive();
    } catch (reason) {
      controller.abort(reason);
    }
  }, 250);
  timer.unref();
  try {
    const result = await operation(controller.signal);
    assertActive();
    return result;
  } finally {
    clearInterval(timer);
  }
}
