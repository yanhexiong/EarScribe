import type { UpdatePreferences, UpdateStatus } from '@listening/contracts';
import { desktopInvoke } from '../platform/desktop';
import { defaultTransport } from './connection';
export type UpdateAction =
  'status' | 'auto' | 'check' | 'preferences' | 'download' | 'cancel' | 'install';
export function appUpdate(
  action: UpdateAction,
  tag?: string,
  preferences?: Partial<UpdatePreferences>,
): Promise<UpdateStatus> {
  const invoke = desktopInvoke();
  if (invoke) return invoke('app_update', { action, tag, preferences });
  if (action === 'status') return defaultTransport.request('/updates');
  if (action === 'check' || action === 'auto')
    return defaultTransport.request('/updates/check', {
      method: 'POST',
      body: JSON.stringify({ manual: action === 'check' }),
    });
  if (action === 'preferences')
    return defaultTransport.request('/updates/preferences', {
      method: 'PUT',
      body: JSON.stringify(preferences),
    });
  throw Error('unsupported');
}
