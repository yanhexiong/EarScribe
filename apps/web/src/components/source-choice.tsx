import { useEffect, useId, useState } from 'react';
import { Check, LoaderCircle } from 'lucide-react';
import { useCopy } from '../i18n/context';
import './source-choice.css';

export interface SourcePreset {
  value: string;
  label: string;
  hint: string;
}

/**
 * Picks a download server: well-known presets save on selection, any other address is typed
 * into "自定义" and saved explicitly.
 */
export function SourceChoice({
  legend,
  presets,
  value,
  saving,
  disabled = false,
  onSave,
}: {
  legend: string;
  presets: readonly SourcePreset[];
  /** The saved address. */
  value: string;
  saving: boolean;
  disabled?: boolean;
  onSave: (value: string) => Promise<boolean>;
}) {
  const t = useCopy();
  const name = useId();
  const presetOf = (address: string) =>
    presets.find((preset) => sameAddress(preset.value, address))?.value ?? null;
  // The selected preset, or null for "custom"; it moves at once and reverts if saving fails.
  const [choice, setChoice] = useState(() => presetOf(value));
  const [draft, setDraft] = useState(presetOf(value) ? '' : value);
  const [justSaved, setJustSaved] = useState(false);

  useEffect(() => {
    const preset = presets.find((item) => sameAddress(item.value, value))?.value ?? null;
    setChoice(preset);
    setDraft(preset ? '' : value);
  }, [presets, value]);

  useEffect(() => {
    if (!justSaved) return;
    const timer = window.setTimeout(() => setJustSaved(false), 2500);
    return () => window.clearTimeout(timer);
  }, [justSaved]);

  async function save(next: string) {
    setJustSaved(false);
    if (await onSave(next)) setJustSaved(true);
    else setChoice(presetOf(value));
  }

  const draftValid = isHttpAddress(draft);
  return (
    <fieldset className="source-choice" disabled={disabled}>
      <legend>
        {t(legend)}
        <span className="source-choice__status" role="status">
          {saving ? (
            <>
              <LoaderCircle className="spin" size={13} aria-hidden="true" />
              {t(' 正在保存')}
            </>
          ) : justSaved ? (
            <>
              <Check size={13} aria-hidden="true" />
              {t(' 已保存')}
            </>
          ) : null}
        </span>
      </legend>
      {presets.map((preset) => (
        <label key={preset.value} className="source-choice__option">
          <input
            type="radio"
            name={name}
            checked={choice === preset.value}
            disabled={saving}
            onChange={() => {
              setChoice(preset.value);
              if (!sameAddress(preset.value, value)) void save(preset.value);
            }}
          />
          <span>
            <strong>{t(preset.label)}</strong>
            <small>{t(preset.hint)}</small>
          </span>
        </label>
      ))}
      <label className="source-choice__option">
        <input
          type="radio"
          name={name}
          checked={choice === null}
          disabled={saving}
          onChange={() => setChoice(null)}
        />
        <span>
          <strong>{t('自定义地址')}</strong>
          <small>{t('公司或学校提供的镜像')}</small>
        </span>
      </label>
      {choice === null ? (
        <form
          className="source-choice__custom"
          onSubmit={(event) => {
            event.preventDefault();
            if (draftValid) void save(draft.trim());
          }}
        >
          <input
            type="url"
            aria-label={t('{0}地址', '{0} URL', [t(legend)])}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="https://"
            aria-invalid={draft.trim() !== '' && !draftValid}
          />
          <button
            className="button button--outline button--small"
            type="submit"
            disabled={saving || !draftValid || sameAddress(draft, value)}
          >
            {t('使用此地址')}
          </button>
          {draft.trim() !== '' && !draftValid ? (
            <small className="source-choice__error">
              {t('请填写以 http:// 或 https:// 开头的地址。')}
            </small>
          ) : null}
        </form>
      ) : null}
    </fieldset>
  );
}

function sameAddress(left: string, right: string) {
  return left.trim().replace(/\/+$/u, '') === right.trim().replace(/\/+$/u, '');
}

function isHttpAddress(value: string) {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}
