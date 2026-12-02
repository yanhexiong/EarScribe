import {
  IMPORT_BILINGUAL_HANDLINGS,
  IMPORT_CONTENT_TYPES,
  type ImportLanguageOptions,
  type ImportParsingOptions,
  type ImportRuleOptions,
} from '@listening/contracts';
import { useId } from 'react';
import { StudioOption, StudioSelect } from '../../components/studio-select';
import { useCopy } from '../../i18n/context';
import { bilingualLabels, contentLabels, localizedLabel } from './labels';

const parsingBooleans = [
  ['preferSubtitles', '优先使用字幕', 'Prefer subtitles'],
  ['enableOcr', '允许 OCR', 'Allow OCR'],
  ['splitSentences', '自动断句', 'Split sentences'],
  ['preserveSpeakers', '保留说话人', 'Preserve speaker labels'],
  ['preserveTimestamps', '保留时间戳', 'Preserve timestamps'],
] as const;
const languageFields = [
  ['sourceLanguage', '原文语言', 'Source language'],
  ['translationLanguage', '译文语言', 'Translation language'],
] as const;

export function ImportRuleOptionFields({
  value,
  onChange,
  disabled,
  inherit,
}: {
  value: ImportRuleOptions;
  onChange: (value: ImportRuleOptions) => void;
  disabled?: boolean;
  inherit?: boolean;
}) {
  const t = useCopy();
  const id = useId();
  const defaultLabel = inherit
    ? t('沿用规则', 'Inherit rule')
    : t('使用应用默认值', 'Use app default');

  function language(patch: Partial<ImportLanguageOptions>) {
    onChange({ ...value, language: { ...value.language, ...patch } });
  }

  function parsing(patch: Partial<ImportParsingOptions>) {
    onChange({ ...value, parsingOptions: { ...value.parsingOptions, ...patch } });
  }

  return (
    <div className="import-rules-fields">
      <label className="field-label" htmlFor={id + '-content'}>
        {t('内容类型', 'Content type')}
        <StudioSelect
          id={id + '-content'}
          value={value.contentType ?? ''}
          disabled={disabled}
          onValueChange={(contentType) =>
            onChange({
              ...value,
              contentType: (contentType || undefined) as ImportRuleOptions['contentType'],
            })
          }
        >
          <StudioOption value="">{defaultLabel}</StudioOption>
          {IMPORT_CONTENT_TYPES.map((kind) => (
            <StudioOption key={kind} value={kind}>
              {localizedLabel(t, contentLabels[kind])}
            </StudioOption>
          ))}
        </StudioSelect>
      </label>
      {languageFields.map(([key, zh, en]) => (
        <label key={key} className="field-label">
          {t(zh, en)}
          <input
            value={value.language?.[key] ?? ''}
            placeholder={defaultLabel}
            maxLength={20}
            spellCheck={false}
            pattern="[a-zA-Z][a-zA-Z0-9_\-]{0,19}"
            title={t('语言代码，例如 en 或 zh-CN', 'Language code, such as en or zh-CN')}
            disabled={disabled}
            onChange={(event) => language({ [key]: event.target.value || undefined })}
          />
        </label>
      ))}
      <label className="field-label" htmlFor={id + '-bilingual'}>
        {t('双语处理', 'Bilingual handling')}
        <StudioSelect
          id={id + '-bilingual'}
          value={value.language?.bilingualHandling ?? ''}
          disabled={disabled}
          onValueChange={(handling) =>
            language({
              bilingualHandling: (handling ||
                undefined) as ImportLanguageOptions['bilingualHandling'],
            })
          }
        >
          <StudioOption value="">{defaultLabel}</StudioOption>
          {IMPORT_BILINGUAL_HANDLINGS.map((kind) => (
            <StudioOption key={kind} value={kind}>
              {localizedLabel(t, bilingualLabels[kind])}
            </StudioOption>
          ))}
        </StudioSelect>
      </label>
      {parsingBooleans.map(([key, zh, en]) => {
        const fieldId = id + '-' + key;
        const current = value.parsingOptions?.[key];
        return (
          <label className="field-label" htmlFor={fieldId} key={key}>
            {t(zh, en)}
            <StudioSelect
              id={fieldId}
              disabled={disabled}
              value={current === undefined ? '' : String(current)}
              onValueChange={(option) => parsing({ [key]: option ? option === 'true' : undefined })}
            >
              <StudioOption value="">{defaultLabel}</StudioOption>
              <StudioOption value="true">{t('启用', 'Enabled')}</StudioOption>
              <StudioOption value="false">{t('禁用', 'Disabled')}</StudioOption>
            </StudioSelect>
          </label>
        );
      })}
    </div>
  );
}
