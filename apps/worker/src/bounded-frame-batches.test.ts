import { describe, expect, it, vi } from 'vitest';
import { consumeBoundedFrameBatches } from './bounded-frame-batches.js';

describe('bounded frame pipeline', () => {
  it('overlaps ordered production and sequential batches within the queue bound', async () => {
    let producerFinished = false;
    let producerWasRunningOnFirstConsume = false;
    let activeConsumers = 0;
    let maximumConsumers = 0;
    const result = await consumeBoundedFrameBatches<number, number, string>({
      batchSize: 2,
      queueCapacity: 2,
      produce: async (emit) => {
        for (let frame = 0; frame < 9; frame += 1) await emit(frame);
        producerFinished = true;
        return 'complete';
      },
      consume: async (frames) => {
        producerWasRunningOnFirstConsume ||= !producerFinished;
        activeConsumers += 1;
        maximumConsumers = Math.max(maximumConsumers, activeConsumers);
        await new Promise((resolve) => setTimeout(resolve, 2));
        activeConsumers -= 1;
        return frames.map((frame) => frame * 10);
      },
    });

    expect(result).toMatchObject({
      plan: 'complete',
      values: [0, 10, 20, 30, 40, 50, 60, 70, 80],
      produced: 9,
      maxQueued: 2,
    });
    expect(producerWasRunningOnFirstConsume).toBe(true);
    expect(maximumConsumers).toBe(1);
  });

  it('propagates producer failure after joining any consumer work', async () => {
    const producerError = new Error('decode failed');
    const onConsumerError = vi.fn();
    await expect(
      consumeBoundedFrameBatches({
        batchSize: 2,
        queueCapacity: 2,
        produce: async (emit) => {
          await emit(1);
          await emit(2);
          throw producerError;
        },
        consume: async (frames) => frames,
        onConsumerError,
      }),
    ).rejects.toBe(producerError);
    expect(onConsumerError).toHaveBeenCalledWith(producerError);
  });

  it('aborts a pending OCR batch when decoding fails without an unhandled rejection', async () => {
    const producerError = new Error('decode failed during overlapping OCR');
    let markConsumerStarted!: () => void;
    const consumerStarted = new Promise<void>((resolve) => {
      markConsumerStarted = resolve;
    });
    let abortConsumer!: (error: Error) => void;
    const result = consumeBoundedFrameBatches({
      batchSize: 1,
      queueCapacity: 2,
      produce: async (emit) => {
        await emit(1);
        await emit(2);
        await consumerStarted;
        throw producerError;
      },
      consume: async () => {
        markConsumerStarted();
        return new Promise<never>((_resolve, reject) => {
          abortConsumer = reject;
        });
      },
      onProducerError: abortConsumerError,
    });
    function abortConsumerError(error: Error) {
      abortConsumer(error);
    }

    await expect(result).rejects.toBe(producerError);
  });

  it('stops a producer blocked by the bound when OCR rejects', async () => {
    const consumerError = new Error('OCR failed');
    const onConsumerError = vi.fn();
    let producerStopped = false;
    await expect(
      consumeBoundedFrameBatches({
        batchSize: 1,
        queueCapacity: 1,
        produce: async (emit) => {
          try {
            for (let frame = 0; frame < 20; frame += 1) await emit(frame);
          } finally {
            producerStopped = true;
          }
          return 'unreachable';
        },
        consume: async () => {
          throw consumerError;
        },
        onConsumerError,
      }),
    ).rejects.toBe(consumerError);
    expect(producerStopped).toBe(true);
    expect(onConsumerError).toHaveBeenCalledWith(consumerError);
  });
});
