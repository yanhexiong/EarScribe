import { english } from './english';

export const LOCALE_KEY = 'listening.locale';
export type Locale = 'zh-CN' | 'en';
export type Message = (
  zh: string,
  english?: string,
  values?: readonly (string | number | null | undefined)[],
) => string;

export function isLocale(value: string | null | undefined): value is Locale {
  return value === 'zh-CN' || value === 'en';
}

export function defaultLocaleFromSystem(languages?: readonly string[] | string | null): Locale {
  const tags = typeof languages === 'string' ? [languages] : (languages ?? []);
  const tag = tags.map((language) => language.trim()).find(Boolean);
  return !tag || tag.split(/[-_]/, 1)[0].toLowerCase() === 'zh' ? 'zh-CN' : 'en';
}

export function resolveLocale(
  saved?: string | null,
  native?: string | null,
  systemLanguages?: readonly string[] | string | null,
): Locale {
  if (isLocale(native)) return native;
  if (isLocale(saved)) return saved;
  return defaultLocaleFromSystem(systemLanguages);
}

const slot = /\{(\d+)\}/g;

type FormattedMessage = {
  pattern: RegExp;
  indexes: number[];
  english: string;
  fixedLength: number;
};
let formattedMessages: FormattedMessage[] | undefined;

// Some stored task and error messages arrive with their values already inserted by the service.
function translateFormatted(text: string): string {
  if (!/\p{Script=Han}/u.test(text)) return text;
  formattedMessages ??= Object.entries(english)
    .filter(([key]) => key.includes('{') && /\p{Script=Han}/u.test(key))
    .flatMap(([key, english]) => {
      const matches = [...key.matchAll(slot)];
      if (!matches.length) return [];
      const escape = (literal: string) => literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      let pattern = '^';
      let last = 0;
      for (const match of matches) {
        pattern += escape(key.slice(last, match.index)) + '([\\s\\S]*?)';
        last = match.index + match[0].length;
      }
      pattern += escape(key.slice(last)) + '$';
      return [
        {
          pattern: new RegExp(pattern, 'u'),
          indexes: matches.map((match) => Number(match[1])),
          fixedLength: key.replace(slot, '').length,
          english,
        },
      ];
    })
    .sort((a, b) => b.fixedLength - a.fixedLength);
  for (const { pattern, indexes, english } of formattedMessages) {
    const match = pattern.exec(text);
    if (!match) continue;
    return english.replace(slot, (original, index) => {
      const position = indexes.indexOf(Number(index));
      return position === -1 ? original : (match[position + 1] ?? original);
    });
  }
  return text;
}

export function translate(
  locale: Locale,
  zh: string,
  inline?: string,
  values?: readonly (string | number | null | undefined)[],
) {
  const message =
    locale === 'en'
      ? (inline ??
        (Object.hasOwn(english, zh) ? english[zh] : values ? zh : translateFormatted(zh)))
      : zh;
  return values
    ? message.replace(slot, (match, index) =>
        Number(index) < values.length ? String(values[Number(index)] ?? '') : match,
      )
    : message;
}
