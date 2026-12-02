import { ApiFailure } from '../../api/http-api';
import type { Message } from '../../i18n/messages';

/** Turns a settings failure into one sentence; 409s name the features that still use the model. */
export function describeModelSettingsError(error: unknown, fallback: string, t: Message): string {
  if (!(error instanceof Error)) return fallback;
  if (!(error instanceof ApiFailure) || error.code !== 'conflict') return error.message || fallback;
  const details = error.details;
  const features =
    details && typeof details === 'object' && 'features' in details
      ? (details as { features?: unknown }).features
      : undefined;
  const users = Array.isArray(features)
    ? features.flatMap((item: unknown) =>
        item && typeof item === 'object' && typeof (item as { label?: unknown }).label === 'string'
          ? [
              {
                label: (item as { label: string }).label,
                inherited: (item as { inherited?: unknown }).inherited === true,
              },
            ]
          : [],
      )
    : [];
  if (!users.length) return error.message;
  const anyInherited = users.some((user) => user.inherited);
  return (
    t(error.message).replace(/[。.]$/u, '') +
    t('：', ': ') +
    users
      .map((user) => t(user.label) + (user.inherited ? t('（跟随默认）') : ''))
      .join(t('、', ', ')) +
    t(
      anyInherited
        ? '。先在“功能分配”里给它们换一个模型，跟随默认的功能也可以设为“不使用”。'
        : '。先在“功能分配”里给它们换一个模型。',
    )
  );
}
