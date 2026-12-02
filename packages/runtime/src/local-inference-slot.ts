import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { SqliteStore } from '@listening/storage';

type SlotRuntime = { store: Pick<SqliteStore<unknown>, 'get' | 'put' | 'remove' | 'transaction'> };

const slotSchema = z
  .object({
    token: z.string().min(1),
    owner: z.string().min(1),
    expiresAt: z.number().nonnegative(),
  })
  .strict();
const collection = 'localInference';
const leaseMs = 60_000;
export const decodeLocalInferenceSlot = (value: unknown) => slotSchema.parse(value);

export function localInferenceBusy(runtime: SlotRuntime, id = 'cpu'): boolean {
  const slot = runtime.store.get(collection, id, (value) => slotSchema.parse(value));
  return Boolean(slot && slot.expiresAt > Date.now());
}

/** One CPU inference lease shared by server previews and background workers. */
export async function withLocalInferenceSlot<T>(
  runtime: SlotRuntime,
  owner: { id: string; runId?: string } | string,
  signal: AbortSignal,
  work: (signal: AbortSignal) => Promise<T>,
  onQueued?: () => void,
): Promise<T> {
  return withLocalResourceSlot(runtime, 'cpu', owner, signal, work, onQueued);
}

export async function withLocalResourceSlot<T>(
  runtime: SlotRuntime,
  id: string,
  owner: { id: string; runId?: string } | string,
  signal: AbortSignal,
  work: (signal: AbortSignal) => Promise<T>,
  onQueued?: () => void,
): Promise<T> {
  const token = randomUUID();
  const ownerId = typeof owner === 'string' ? owner : `${owner.id}/${owner.runId ?? ''}`;
  const controller = new AbortController();
  const combined = AbortSignal.any([signal, controller.signal]);
  let queued = false;
  for (;;) {
    combined.throwIfAborted();
    const acquired = runtime.store.transaction(() => {
      const current = runtime.store.get(collection, id, (value) => slotSchema.parse(value));
      if (current && current.expiresAt > Date.now()) return false;
      runtime.store.put(collection, id, { token, owner: ownerId, expiresAt: Date.now() + leaseMs });
      return true;
    });
    if (acquired) break;
    if (!queued) onQueued?.();
    queued = true;
    await delay(200, undefined, { signal: combined });
  }
  const heartbeat = setInterval(() => {
    try {
      runtime.store.transaction(() => {
        const current = runtime.store.get(collection, id, (value) => slotSchema.parse(value));
        if (current?.token !== token) throw new Error('本地识别资源租约已失效，请重试任务。');
        runtime.store.put(collection, id, { ...current, expiresAt: Date.now() + leaseMs });
      });
    } catch (error) {
      controller.abort(error);
    }
  }, 15_000);
  heartbeat.unref();
  try {
    combined.throwIfAborted();
    return await work(combined);
  } finally {
    clearInterval(heartbeat);
    try {
      runtime.store.transaction(() => {
        const current = runtime.store.get(collection, id, (value) => slotSchema.parse(value));
        if (current?.token === token) runtime.store.remove(collection, id);
      });
    } catch (error) {
      // A committed operation must not become a reported failure during lease cleanup.
      console.warn('本地资源租约未能释放，将在一分钟内自动过期。', error);
    }
  }
}
