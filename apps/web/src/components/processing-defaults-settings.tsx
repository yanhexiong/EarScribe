import { StudioSummary } from './studio-summary';
import { LoaderCircle, Save } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import {
  defaultAudioProcessingConfig,
  type MaterialProcessingOptions,
  type TextProcessingConfig,
} from '@listening/contracts';
import { processingRequest } from '../api/processing';
import { useCopy } from '../i18n/context';
import { ErrorState, LoadingState } from './feedback';
import {
  AudioProcessingFields,
  SentenceProcessingFields,
  processingOptionsError,
} from './material-processing-options';
import { TextProcessingSettings } from './text-processing-settings';

function processingDefaults(config: TextProcessingConfig): MaterialProcessingOptions {
  return {
    splitOnCommas: config.splitOnCommas,
    maxSentenceWords: config.maxSentenceWords ?? 25,
    audio: config.audio ?? defaultAudioProcessingConfig,
  };
}

export function ProcessingDefaultsSettings() {
  const t = useCopy();
  const [config, setConfig] = useState<TextProcessingConfig>();
  const [draft, setDraft] = useState<MaterialProcessingOptions>();
  const [saving, setSaving] = useState<'defaults' | 'rules' | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  async function load(signal?: AbortSignal) {
    setError('');
    try {
      const next = await processingRequest<TextProcessingConfig>('/text-processing', { signal });
      if (signal?.aborted) return;
      setConfig(next);
      setDraft(processingDefaults(next));
    } catch (reason) {
      if (!signal?.aborted)
        setError(reason instanceof Error ? reason.message : '无法读取默认文稿处理规则。');
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, []);

  async function persist(patch: Partial<TextProcessingConfig>, section: 'defaults' | 'rules') {
    if (!config) throw new Error('无法读取默认文稿处理规则。');
    const { version, schemaVersion: _schemaVersion, ...current } = config;
    setSaving(section);
    try {
      const next = await processingRequest<TextProcessingConfig>('/text-processing', {
        method: 'PUT',
        body: JSON.stringify({ ...current, ...patch, expectedVersion: version }),
      });
      setConfig(next);
      return next;
    } finally {
      setSaving(null);
    }
  }

  const problem = draft ? processingOptionsError(draft) : '';
  const dirty =
    draft && config && JSON.stringify(draft) !== JSON.stringify(processingDefaults(config));

  function edit(next: MaterialProcessingOptions) {
    setDraft(next);
    setSaved(false);
    setError('');
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || saving || problem || !dirty) return;
    setError('');
    try {
      setDraft(processingDefaults(await persist(draft, 'defaults')));
      setSaved(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '默认文稿处理规则保存失败。');
    }
  }

  return (
    <section
      className="settings-section"
      id="text-processing"
      aria-labelledby="processing-defaults-title"
      tabIndex={-1}
    >
      <div className="settings-section-heading">
        <h2 id="processing-defaults-title">{t('默认文稿处理与静音规则')}</h2>
      </div>
      {error ? (
        <ErrorState message={t(error)} onRetry={!config ? () => void load() : undefined} />
      ) : null}
      {!config && !error ? <LoadingState label={t('正在读取文稿处理规则…')} /> : null}
      {config && draft ? (
        <>
          <form className="processing-defaults-form" onSubmit={(event) => void save(event)}>
            <SentenceProcessingFields value={draft} onChange={edit} disabled={Boolean(saving)} />
            <AudioProcessingFields
              legend={t('默认长静音检测', 'Default long-silence detection')}
              value={draft.audio ?? defaultAudioProcessingConfig}
              onChange={(audio) => edit({ ...draft, audio })}
              disabled={Boolean(saving)}
            />
            {problem ? (
              <p className="inline-error" role="alert">
                {t(problem)}
              </p>
            ) : null}
            <div className="settings-preferences__actions">
              {saved ? <small role="status">{t('默认文稿处理规则已保存。')}</small> : null}
              <button
                type="submit"
                className="button button--primary button--small"
                disabled={Boolean(saving) || Boolean(problem) || !dirty}
              >
                {saving === 'defaults' ? (
                  <LoaderCircle className="spin" size={15} />
                ) : (
                  <Save size={15} />
                )}
                {t('保存处理默认值')}
              </button>
            </div>
          </form>
          <details className="processing-defaults-cleanup">
            <StudioSummary id="opening-cleanup-label">{t('开场内容清洗规则')}</StudioSummary>
            <TextProcessingSettings
              labelledBy="opening-cleanup-label"
              config={config}
              disabled={Boolean(saving)}
              onSave={(rules) => persist({ rules }, 'rules')}
            />
          </details>
        </>
      ) : null}
    </section>
  );
}
