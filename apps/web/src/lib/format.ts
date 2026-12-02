import { translate, type Locale } from '../i18n/messages';

const sourceNames: Record<string, string> = {
  manual: '个人导入',
  elllo: 'ELLLO',
  british_council_podcasts: 'British Council',
  librivox: 'LibriVox',
  other: '其他来源',
};

export function formatSourceName(source?: string | null, locale: Locale = 'zh-CN') {
  if (!source) return translate(locale, '个人材料', 'Personal material');
  return sourceNames[source] ? translate(locale, sourceNames[source]) : source;
}

export function formatDuration(milliseconds?: number | null) {
  if (milliseconds == null || !Number.isFinite(milliseconds)) return '—';
  const seconds = Math.floor(milliseconds / 1000);
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return minutes + ':' + String(remainder).padStart(2, '0');
}

export function formatDate(
  value?: string | null,
  options: Intl.DateTimeFormatOptions = {},
  locale: Locale = 'zh-CN',
) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    ...options,
  }).format(date);
}

export function formatRelative(value?: string | null, locale: Locale = 'zh-CN') {
  if (!value) return translate(locale, '尚无记录', 'No activity yet');
  const difference = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(difference)) return '—';
  const hours = Math.floor(difference / 3600000);
  if (locale === 'en' && hours < 24 * 7) {
    if (hours < 1) return 'Just now';
    const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
    return hours < 24
      ? relative.format(-hours, 'hour')
      : relative.format(-Math.floor(hours / 24), 'day');
  }
  if (hours < 1) return '刚刚';
  if (hours < 24) return hours + ' 小时前';
  const days = Math.floor(hours / 24);
  if (days === 1) return '昨天';
  if (days < 7) return days + ' 天前';
  return formatDate(value, undefined, locale);
}

export function capitalize(value: string) {
  return value.replaceAll('_', ' ');
}
