import { defaultTransport } from './connection';

/** Requests for text and audio processing tools use the same transport as practice. */
export function processingRequest<T>(path: string, init?: RequestInit): Promise<T> {
  return defaultTransport.request<T>(path, init);
}
