import { Check, LoaderCircle, Minus, Plus, Save, SlidersHorizontal, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import {
  DAILY_DICTATION_MAX,
  DAILY_REVIEW_MAX,
  WORKLOAD_DEFAULTS,
  WORKLOAD_PRESETS,
  type BookshelfSummary,
  type DailyPlanSettings,
  type UpdateDailyPlanSettingsInput,
  type WorkloadPreset,
} from '@listening/contracts';
import { useApi } from '../api/context';
import { ApiFailure } from '../api/transport';
import { useLanguage } from '../i18n/context';
import './workload-settings.css';

const presetLabels = {
  light: ['轻量', 'Light'],
  standard: ['标准', 'Standard'],
  intensive: ['强化', 'Intensive'],
  custom: ['自定义', 'Custom'],
} as const;

type SaveWorkload = (input: UpdateDailyPlanSettingsInput) => Promise<DailyPlanSettings>;
type WorkloadPatch = Omit<UpdateDailyPlanSettingsInput, 'expectedVersion'>;

function CountControl({
  label,
  min = 0,
  max,
  value,
  onChange,
  onCommit,
}: {
  label: string;
  min?: number;
  max: number;
  value: string;
  onChange: (value: string) => void;
  onCommit: (value: string) => void;
}) {
  const { t } = useLanguage();
  const inputId = useId();
  const changed = useRef(false);
  const count = Math.min(max, Math.max(min, Number(value) || min));
  return (
    <div className="workload-count">
      <label htmlFor={inputId}>{label}</label>
      <span className="workload-stepper">
        <button
          type="button"
          aria-label={t('减少{0}', 'Decrease {0}', [label])}
          disabled={count <= min}
          onClick={() => onCommit(String(Math.max(min, count - 1)))}
        >
          <Minus size={15} />
        </button>
        <input
          id={inputId}
          type="number"
          inputMode="numeric"
          required
          min={min}
          max={max}
          step={1}
          value={value}
          onChange={(event) => {
            changed.current = true;
            onChange(event.target.value);
          }}
          onBlur={(event) => {
            if (!changed.current) return;
            changed.current = false;
            const value = event.currentTarget.value;
            onCommit(event.currentTarget.validity.valid ? value : '');
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
        />
        <button
          type="button"
          aria-label={t('增加{0}', 'Increase {0}', [label])}
          disabled={count >= max}
          onClick={() => onCommit(String(Math.min(max, count + 1)))}
        >
          <Plus size={15} />
        </button>
      </span>
    </div>
  );
}

function WorkloadForm({
  settings,
  shelves,
  onSave,
}: {
  settings: DailyPlanSettings;
  shelves?: BookshelfSummary[];
  onSave: SaveWorkload;
}) {
  const { t } = useLanguage();
  const api = useApi();
  const group = useId();
  const [preset, setPreset] = useState(settings.workloadPreset);
  const [reviews, setReviews] = useState(String(settings.dailyReviewCount));
  const [dictations, setDictations] = useState(String(settings.dailyDictationCount));
  const [minutes, setMinutes] = useState(String(settings.dailyMinutes));
  const [includeReviews, setIncludeReviews] = useState(settings.includeReviews);
  const [prioritizeErrors, setPrioritizeErrors] = useState(settings.prioritizeOverdueErrors);
  const [shelfIds, setShelfIds] = useState(settings.shelfIds);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');

  const editingReview = useRef(false);
  const editingDictation = useRef(false);
  const editingMinutes = useRef(false);
  const writes = useRef(Promise.resolve({ settings, saved: false }));

  function save(patch: WorkloadPatch) {
    setSaving(true);
    setSaved(false);
    setError('');
    const write = writes.current.then(async ({ settings: current }) => {
      let latest = current;
      try {
        try {
          const next = await onSave({ ...patch, expectedVersion: latest.version });
          return { settings: next, saved: true };
        } catch (reason) {
          if (!(reason instanceof ApiFailure) || reason.status !== 409) throw reason;
          latest = await api.getPlanSettings();
          const next = await onSave({ ...patch, expectedVersion: latest.version });
          return { settings: next, saved: true };
        }
      } catch (reason) {
        if (writes.current === write)
          setError(
            reason instanceof Error
              ? reason.message
              : t('学习量保存失败。', 'Could not save workload.'),
          );
        return { settings: latest, saved: false };
      }
    });
    writes.current = write;
    void write.then(({ settings: next, saved }) => {
      if (writes.current !== write) return;
      setSaving(false);
      setSaved(saved);
      setPreset(next.workloadPreset);
      if (!editingReview.current) setReviews(String(next.dailyReviewCount));
      if (!editingDictation.current) setDictations(String(next.dailyDictationCount));
      if (!editingMinutes.current) setMinutes(String(next.dailyMinutes));
      setIncludeReviews(next.includeReviews);
      setPrioritizeErrors(next.prioritizeOverdueErrors);
      setShelfIds(next.shelfIds);
    });
  }

  function choosePreset(next: WorkloadPreset) {
    setPreset(next);
    if (next !== 'custom') {
      setReviews(String(WORKLOAD_DEFAULTS[next].dailyReviewCount));
      setDictations(String(WORKLOAD_DEFAULTS[next].dailyDictationCount));
      setIncludeReviews(true);
    }
    save(
      next === 'custom' ? { workloadPreset: next } : { workloadPreset: next, includeReviews: true },
    );
  }

  function commitCount(kind: 'review' | 'dictation', value: string) {
    if (kind === 'review') editingReview.current = false;
    else editingDictation.current = false;
    if (value === '') {
      void writes.current.then(({ settings: current }) => {
        if (kind === 'review') setReviews(String(current.dailyReviewCount));
        else setDictations(String(current.dailyDictationCount));
      });
      return;
    }
    const count = Number(value);
    setPreset('custom');
    if (kind === 'review') {
      setReviews(value);
      if (count > 0) setIncludeReviews(true);
      save({
        workloadPreset: 'custom',
        dailyReviewCount: count,
        ...(count > 0 ? { includeReviews: true } : {}),
      });
    } else {
      setDictations(value);
      save({ workloadPreset: 'custom', dailyDictationCount: count });
    }
  }

  return (
    <div className="workload-form" data-testid="daily-plan-settings">
      <fieldset className="workload-presets">
        <legend>{t('每日学习量', 'Daily workload')}</legend>
        {WORKLOAD_PRESETS.map((option) => (
          <label key={option}>
            <input
              type="radio"
              name={group}
              value={option}
              checked={preset === option}
              onChange={() => choosePreset(option)}
            />
            <span>{t(presetLabels[option][0], presetLabels[option][1])}</span>
          </label>
        ))}
      </fieldset>
      <fieldset className="workload-counts">
        <CountControl
          label={t('每日复习', 'Daily reviews')}
          value={reviews}
          max={DAILY_REVIEW_MAX}
          onChange={(value) => {
            editingReview.current = true;
            setReviews(value);
          }}
          onCommit={(value) => commitCount('review', value)}
        />
        <CountControl
          label={t('新听写', 'New dictations')}
          value={dictations}
          max={DAILY_DICTATION_MAX}
          onChange={(value) => {
            editingDictation.current = true;
            setDictations(value);
          }}
          onCommit={(value) => commitCount('dictation', value)}
        />
      </fieldset>
      <details className="workload-scope">
        <summary>{t('计划范围', 'Plan scope')}</summary>
        <CountControl
          label={t('每日计划目标时长（分钟）', 'Daily time goal (minutes)')}
          value={minutes}
          min={5}
          max={180}
          onChange={(value) => {
            editingMinutes.current = true;
            setMinutes(value);
          }}
          onCommit={(value) => {
            editingMinutes.current = false;
            if (value === '') {
              void writes.current.then(({ settings }) => setMinutes(String(settings.dailyMinutes)));
              return;
            }
            setMinutes(value);
            save({ dailyMinutes: Number(value) });
          }}
        />
        <label className="workload-scope-option">
          <input
            type="checkbox"
            checked={includeReviews}
            onChange={(event) => {
              setIncludeReviews(event.target.checked);
              save({ includeReviews: event.target.checked });
            }}
          />
          <strong>{t('优先安排到期复习', 'Prioritize due reviews')}</strong>
        </label>
        <label className="workload-scope-option">
          <input
            type="checkbox"
            checked={prioritizeErrors}
            onChange={(event) => {
              setPrioritizeErrors(event.target.checked);
              save({ prioritizeOverdueErrors: event.target.checked });
            }}
          />
          <strong>{t('优先安排逾期和高频错题', 'Prioritize overdue and frequent errors')}</strong>
        </label>
        {shelves?.length ? (
          <fieldset className="workload-collections">
            <legend>
              {t(
                '选择合集（留空时使用全部素材）',
                'Collections (leave empty to use all materials)',
              )}
            </legend>
            <div className="workload-collection-options">
              {shelves.map((shelf) => (
                <label className="workload-scope-option" key={shelf.id}>
                  <input
                    type="checkbox"
                    checked={shelfIds.includes(shelf.id)}
                    onChange={(event) => {
                      const next = event.target.checked
                        ? [...shelfIds, shelf.id]
                        : shelfIds.filter((id) => id !== shelf.id);
                      setShelfIds(next);
                      save({ shelfIds: next });
                    }}
                  />
                  <strong>{shelf.title}</strong>
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}
      </details>
      <div className="workload-footer">
        {error ? (
          <span className="workload-error" role="alert">
            {error}
          </span>
        ) : null}
        <span role="status">
          {saving ? (
            <LoaderCircle size={14} className="spin" />
          ) : saved ? (
            <Check size={14} />
          ) : (
            <Save size={14} />
          )}
          {saving
            ? t('正在保存学习量…', 'Saving workload…')
            : saved
              ? t('学习量已保存。', 'Workload saved.')
              : t('自动保存', 'Autosaves')}
        </span>
      </div>
    </div>
  );
}

export function WorkloadSettings({
  settings,
  shelves,
  onSave,
}: {
  settings: DailyPlanSettings;
  shelves?: BookshelfSummary[];
  onSave: SaveWorkload;
}) {
  const { t } = useLanguage();
  return (
    <section className="workload-settings-section" aria-label={t('学习量', 'Workload')}>
      <h3>{t('学习量', 'Workload')}</h3>
      <WorkloadForm settings={settings} shelves={shelves} onSave={onSave} />
    </section>
  );
}

export function WorkloadTrigger({
  settings,
  shelves,
  onSave,
  disabled,
}: {
  settings: DailyPlanSettings;
  shelves: BookshelfSummary[];
  onSave: SaveWorkload;
  disabled?: boolean;
}) {
  const api = useApi();
  const { t } = useLanguage();
  const title = useId();
  const dialogId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<DailyPlanSettings>();
  return (
    <>
      <button
        className="button button--outline"
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={draft !== undefined}
        aria-controls={dialogId}
        onClick={() => {
          setDraft(settings);
          dialog.current?.showModal();
          void api.getPlanSettings().then(
            (current) =>
              setDraft((previous) => (previous?.version === settings.version ? current : previous)),
            () => undefined,
          );
        }}
      >
        <SlidersHorizontal size={16} />
        {t('调整学习量', 'Adjust workload')}
      </button>
      <dialog
        className="workload-dialog"
        id={dialogId}
        ref={dialog}
        aria-labelledby={title}
        onClose={() => setDraft(undefined)}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <div className="workload-dialog-content">
          <header className="workload-dialog-heading">
            <h2 id={title}>{t('调整学习量', 'Adjust workload')}</h2>
            <button
              className="button button--quiet button--icon"
              type="button"
              aria-label={t('关闭', 'Close')}
              onClick={() => dialog.current?.close()}
            >
              <X size={18} />
            </button>
          </header>
          <p>
            {t('更改会重新安排今天尚未开始的任务。', 'Changes rebalance today’s unstarted tasks.')}
          </p>
          {draft ? (
            <WorkloadForm key={draft.version} settings={draft} shelves={shelves} onSave={onSave} />
          ) : null}
        </div>
      </dialog>
    </>
  );
}
