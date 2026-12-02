import { del, get, keys, set } from 'idb-keyval';
import { defaultTransport } from './connection';

export interface OfflineSessionDraft {
  sessionId: string;
  savedAt: string;
  answersByBlank: Record<string, string>;
  skippedBlankIds?: string[];
  currentSegmentId: string | null;
  audioPositionMs: number;
}

function prefix() {
  return defaultTransport.baseUrl
    ? `dictation-draft@${encodeURIComponent(defaultTransport.baseUrl)}:`
    : 'dictation-draft:';
}

export async function clearOfflineDrafts() {
  const scope = prefix();
  const draftKeys = (await keys()).filter(
    (value) => typeof value === 'string' && value.startsWith(scope),
  );
  await Promise.all(draftKeys.map((draftKey) => del(draftKey)));
}

export function readOfflineDraft(sessionId: string) {
  return get<OfflineSessionDraft>(prefix() + sessionId);
}

export function writeOfflineDraft(draft: OfflineSessionDraft) {
  return set(prefix() + draft.sessionId, draft);
}

export function clearOfflineDraft(sessionId: string) {
  return del(prefix() + sessionId);
}
