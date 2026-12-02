import { afterEach, expect, it, vi } from 'vitest';
import { setTransportConnection } from './connection';
import { clearOfflineDrafts, readOfflineDraft, writeOfflineDraft } from './offline-drafts';

vi.mock('idb-keyval', () => {
  const values = new Map<string, unknown>();
  return {
    keys: async () => [...values.keys()],
    get: async (key: string) => values.get(key),
    set: async (key: string, value: unknown) => void values.set(key, value),
    del: async (key: string) => void values.delete(key),
  };
});

afterEach(() => setTransportConnection(null));

it('keeps identical session IDs on two services separate, including after a restore', async () => {
  const localDraft = {
    sessionId: 'restored-session',
    savedAt: '2026-11-27T01:00:00Z',
    currentSegmentId: null,
    audioPositionMs: 0,
    answersByBlank: { first: 'local' },
  };
  await writeOfflineDraft(localDraft);
  setTransportConnection({ baseUrl: 'https://paired.example' });
  expect(await readOfflineDraft(localDraft.sessionId)).toBeUndefined();
  const remoteDraft = { ...localDraft, answersByBlank: { first: 'remote' } };
  await writeOfflineDraft(remoteDraft);
  expect(await readOfflineDraft(localDraft.sessionId)).toEqual(remoteDraft);
  await clearOfflineDrafts();
  expect(await readOfflineDraft(localDraft.sessionId)).toBeUndefined();
  setTransportConnection(null);
  expect(await readOfflineDraft(localDraft.sessionId)).toEqual(localDraft);
});
