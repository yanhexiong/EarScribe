import { writeFileSync } from 'node:fs';

/** CLI-only instrumentation. Never retain URLs, headers, bodies or provider errors. */
export function meterImageRequests(path: string, limit: { images: number; requests: number }) {
  const original = globalThis.fetch;
  const entries: { images: number; startedAt: string; milliseconds?: number; status?: number }[] =
    [];
  let images = 0;
  const retries: { retry: number; kind: string; status: number | null; delayMs: number }[] = [];
  const snapshot = () => ({ images, requests: entries.length, entries, retries });
  const persist = () => writeFileSync(path, JSON.stringify(snapshot(), null, 2));
  persist();
  globalThis.fetch = async (input, init) => {
    let count = 0;
    if (typeof init?.body === 'string') {
      try {
        const body = JSON.parse(init.body);
        count = (body.messages ?? [])
          .flatMap((m: { content: unknown }) => (Array.isArray(m.content) ? m.content : []))
          .filter((p: { type?: string }) => p.type === 'image_url').length;
      } catch {
        /* Non-JSON fetch is unrelated to visual recognition. */
      }
    }
    if (!count) return original(input, init);
    if (images + count > limit.images || entries.length + 1 > limit.requests)
      throw new Error('Audit image/request budget exceeded');
    images += count;
    const entry: (typeof entries)[number] = { images: count, startedAt: new Date().toISOString() };
    entries.push(entry);
    persist(); // Count attempts before sending, including HTTP failures and timeouts.
    const start = performance.now();
    try {
      const response = await original(input, init);
      entry.status = response.status;
      return response;
    } finally {
      entry.milliseconds = performance.now() - start;
      persist();
    }
  };
  return {
    snapshot,
    recordRetry: (event: (typeof retries)[number]) => {
      retries.push(event);
      persist();
    },
    restore: () => {
      globalThis.fetch = original;
    },
  };
}
