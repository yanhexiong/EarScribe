import type {
  ImportChannel,
  ImportLinkDetection,
  ImportRule,
  ImportRuleInput,
} from '@listening/contracts';
import { defaultTransport } from '../../api/connection';

const rulePath = (id: string) => '/import-rules/' + encodeURIComponent(id);
const payload = (method: string, body: unknown): RequestInit => ({
  method,
  body: JSON.stringify(body),
});

export const importRuleApi = {
  list(signal?: AbortSignal) {
    return defaultTransport.request<ImportRule[]>('/import-rules', { signal });
  },
  channels(signal?: AbortSignal) {
    return defaultTransport.request<ImportChannel[]>('/imports/channels', { signal });
  },
  detect(url: string, importRuleId?: string, signal?: AbortSignal) {
    return defaultTransport.request<ImportLinkDetection>('/imports/detect', {
      ...payload('POST', { url, importRuleId }),
      signal,
    });
  },
  create(input: ImportRuleInput) {
    return defaultTransport.request<ImportRule>('/import-rules', payload('POST', input));
  },
  update(rule: ImportRule, input: ImportRuleInput) {
    return defaultTransport.request<ImportRule>(
      rulePath(rule.id),
      payload('PUT', { ...input, expectedVersion: rule.version }),
    );
  },
  toggle(rule: ImportRule) {
    return defaultTransport.request<ImportRule>(
      rulePath(rule.id),
      payload('PATCH', { enabled: !rule.enabled }),
    );
  },
  duplicate(rule: ImportRule, name: string, description: string) {
    return defaultTransport.request<ImportRule>(
      rulePath(rule.id) + '/duplicate',
      payload('POST', { name, description }),
    );
  },
  reset(rule: ImportRule) {
    return defaultTransport.request<ImportRule>(rulePath(rule.id) + '/reset', payload('POST', {}));
  },
  remove(rule: ImportRule) {
    return defaultTransport.request<{ removed: boolean }>(rulePath(rule.id), { method: 'DELETE' });
  },
};
