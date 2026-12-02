import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { desktopSettings } from '../platform/desktop';
import { browserStorage } from '../platform/storage';
import { LOCALE_KEY, resolveLocale, translate, type Locale, type Message } from './messages';

interface Language {
  locale: Locale;
  t: Message;
  change(locale: Locale): void;
}

const LanguageContext = createContext<Language>({
  locale: 'zh-CN',
  t: (zh, inline, values) => translate('zh-CN', zh, inline, values),
  change: () => undefined,
});

function initialLocale() {
  const query = desktopSettings() ? new URLSearchParams(location.search).get('locale') : null;
  return resolveLocale(
    browserStorage.get(LOCALE_KEY),
    query,
    typeof navigator !== 'undefined'
      ? navigator.languages?.length
        ? navigator.languages
        : navigator.language
      : undefined,
  );
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState(initialLocale);
  const [saveError, setSaveError] = useState(false);
  useLayoutEffect(() => {
    document.documentElement.lang = locale;
    document.title = translate(locale, '听写间');
    document
      .querySelector('link[rel="manifest"]')
      ?.setAttribute(
        'href',
        locale === 'zh-CN' ? '/manifest.zh-CN.webmanifest' : '/manifest.webmanifest',
      );
    document
      .querySelector('meta[name="description"]')
      ?.setAttribute(
        'content',
        translate(locale, '英语听写与复习工作台', 'English dictation and review workspace'),
      );
  }, [locale]);
  const language = useMemo<Language>(
    () => ({
      locale,
      t: (zh, inline, values) => translate(locale, zh, inline, values),
      change(next) {
        browserStorage.set(LOCALE_KEY, next);
        setLocale(next);
        setSaveError(false);
        const desktop = desktopSettings();
        if (desktop) {
          const url = new URL(location.href);
          if (url.searchParams.has('locale')) {
            url.searchParams.set('locale', next);
            history.replaceState(history.state, '', url);
          }
          void desktop.setLocale(next).catch(() => setSaveError(true));
        }
      },
    }),
    [locale],
  );
  return (
    <LanguageContext.Provider value={language}>
      {saveError ? (
        <p className="notice notice--error" role="alert">
          {language.t(
            '桌面语言未保存，请重试。',
            'The desktop language could not be saved. Try again.',
          )}
        </p>
      ) : null}
      {children}
    </LanguageContext.Provider>
  );
}

export const useLanguage = () => useContext(LanguageContext);
export const useCopy = () => useLanguage().t;
