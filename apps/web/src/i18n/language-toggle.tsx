import { useLanguage } from './context';

export function LanguageToggle() {
  const { locale, t, change } = useLanguage();
  return (
    <div className="language-toggle" role="group" aria-label={t('界面语言', 'Interface language')}>
      <button
        type="button"
        className="language-toggle__option"
        lang={locale}
        aria-label={t('简体中文', 'Simplified Chinese')}
        aria-pressed={locale === 'zh-CN'}
        onClick={() => change('zh-CN')}
      >
        {t('中', 'ZH')}
      </button>
      <button
        className="language-toggle__option"
        type="button"
        lang="en"
        aria-label="English"
        aria-pressed={locale === 'en'}
        onClick={() => change('en')}
      >
        EN
      </button>
    </div>
  );
}
