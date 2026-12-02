export interface BoundedFramePipelineResult<T> {
  values: T[];
  produced: number;
  maxQueued: number;
}

interface WaitingWriter<T> {
  value: T;
  resolve: () => void;
  reject: (error: Error) => void;
}

class BoundedAsyncQueue<T> implements AsyncIterable<T> {
  private values: T[] = [];
  private readers: Array<{
    resolve: (result: IteratorResult<T>) => void;
    reject: (error: Error) => void;
  }> = [];
  private writers: WaitingWriter<T>[] = [];
  private ended = false;
  private failure: Error | undefined;
  maxDepth = 0;

  constructor(private readonly capacity: number) {
    if (!Number.isSafeInteger(capacity) || capacity < 1)
      throw new RangeError('Frame queue capacity must be a positive integer');
  }

  push(value: T): Promise<void> {
    if (this.failure) return Promise.reject(this.failure);
    if (this.ended) return Promise.reject(new Error('Cannot append to a closed frame queue'));
    const reader = this.readers.shift();
    if (reader) {
      reader.resolve({ value, done: false });
      return Promise.resolve();
    }
    if (this.values.length < this.capacity) {
      this.values.push(value);
      this.maxDepth = Math.max(this.maxDepth, this.values.length);
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => this.writers.push({ value, resolve, reject }));
  }

  close(): void {
    if (this.failure || this.ended) return;
    this.ended = true;
    if (!this.values.length) this.finishReaders();
  }

  fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    this.ended = true;
    this.values = [];
    for (const reader of this.readers) reader.reject(error);
    this.readers = [];
    for (const writer of this.writers) writer.reject(error);
    this.writers = [];
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => this.next(),
    };
  }

  private next(): Promise<IteratorResult<T>> {
    if (this.failure) return Promise.reject(this.failure);
    if (this.values.length) {
      const value = this.values.shift()!;
      const writer = this.writers.shift();
      if (writer) {
        this.values.push(writer.value);
        writer.resolve();
      }
      if (this.ended && !this.values.length) this.finishReaders();
      return Promise.resolve({ value, done: false });
    }
    if (this.ended) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve, reject) => this.readers.push({ resolve, reject }));
  }

  private finishReaders(): void {
    for (const reader of this.readers) reader.resolve({ value: undefined, done: true });
    this.readers = [];
  }
}

/** Run frame selection ahead of sequential OCR with bounded memory and joined failures. */
export async function consumeBoundedFrameBatches<TEntry, TValue, TPlan>(input: {
  batchSize: number;
  queueCapacity: number;
  produce: (emit: (entry: TEntry) => Promise<void>) => Promise<TPlan>;
  consume: (entries: readonly TEntry[], offset: number) => Promise<readonly TValue[]>;
  onProducerError?: (error: Error) => void;
  onConsumerError?: (error: Error) => void;
}): Promise<BoundedFramePipelineResult<TValue> & { plan: TPlan }> {
  if (!Number.isSafeInteger(input.batchSize) || input.batchSize < 1)
    throw new RangeError('Frame batch size must be a positive integer');
  const queue = new BoundedAsyncQueue<TEntry>(input.queueCapacity);
  const produce = input
    .produce((entry) => queue.push(entry))
    .then(
      (plan) => {
        queue.close();
        return { plan } as const;
      },
      (error: unknown) => {
        const failure = asError(error);
        input.onProducerError?.(failure);
        queue.fail(failure);
        return { error: failure } as const;
      },
    );
  const values: TValue[] = [];
  let pending: TEntry[] = [];
  let offset = 0;
  try {
    const consume = async (entries: TEntry[]) => {
      values.push(...(await input.consume(entries, offset)));
      offset += entries.length;
    };
    for await (const entry of queue) {
      pending.push(entry);
      if (pending.length === input.batchSize) {
        const current = pending;
        pending = [];
        await consume(current);
      }
    }
    if (pending.length) await consume(pending);
    const result = await produce;
    if ('error' in result) throw result.error;
    return { plan: result.plan, values, produced: offset, maxQueued: queue.maxDepth };
  } catch (error) {
    const failure = asError(error);
    input.onConsumerError?.(failure);
    queue.fail(failure);
    await produce;
    throw failure;
  }
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
