import { StudioSelect, StudioOption } from './studio-select';
import { Check, LoaderCircle, Save } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useApi } from '../api/context';
import type { ServiceSettings } from '../api/types';
import type { DailyPlanSettings, UpdateDailyPlanSettingsInput } from '@listening/contracts';
import { useLanguage } from '../i18n/context';
import { readSentenceMode, reviewBatchOptions, writeSentenceMode } from '../lib/study-preferences';
import { PaletteSettings } from '../theme/palette-picker';
import { ErrorState, LoadingState } from './feedback';
import { ProcessingDefaultsSettings } from './processing-defaults-settings';
import { WorkloadSettings } from './workload-settings';

type Preferences = ServiceSettings['preferences'];

function PreferenceSwitch({
  labelledBy,
  checked,
  disabled,
  onToggle,
}: {
  labelledBy: string;
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  const { t } = useLanguage();
  return (
    <button
      className="preference-switch"
      type="button"
      role="switch"
      aria-labelledby={labelledBy}
      aria-checked={checked}
      disabled={disabled}
      onClick={onToggle}
    >
      <span className="switch-track" aria-hidden="true" />
      <span>{checked ? t('已开启', 'On') : t('已关闭', 'Off')}</span>
    </button>
  );
}

export function PreferenceSettings({ studyOnly = false }: { studyOnly?: boolean }) {
  const api = useApi();
  const { locale, change, t } = useLanguage();
  const [preferences, setPreferences] = useState<Preferences>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [sentenceMode, setSentenceMode] = useState(readSentenceMode);
  const [plan, setPlan] = useState<DailyPlanSettings>();
  const [planError, setPlanError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setPreferences((await api.getSettings()).preferences);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '设置暂时无法读取');
    } finally {
      setLoading(false);
    }
  }, [api]);

  const loadPlan = useCallback(async () => {
    setPlanError('');
    try {
      const next = await api.getPlanSettings();
      setPlan(next);
    } catch (reason) {
      setPlanError(reason instanceof Error ? reason.message : '每日计划偏好暂时无法读取。');
    }
  }, [api]);

  useEffect(() => {
    void load();
    void loadPlan();
  }, [load, loadPlan]);

  async function save(patch: Partial<Preferences>) {
    if (!preferences || saving) return;
    setSaving(true);
    setSaved(false);
    setError('');
    try {
      setPreferences((await api.updateSettings({ preferences: patch })).preferences);
      setSaved(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '学习偏好保存失败');
    } finally {
      setSaving(false);
    }
  }

  async function savePlan(patch: UpdateDailyPlanSettingsInput) {
    return api.updatePlanSettings(patch);
  }

  return (
    <div className="settings-preferences">
      <section
        className={studyOnly ? undefined : 'settings-section'}
        id={studyOnly ? undefined : 'preferences'}
        aria-labelledby={studyOnly ? undefined : 'preferences-title'}
        tabIndex={studyOnly ? undefined : -1}
      >
        <div className="settings-section-heading">
          {studyOnly ? null : (
            <h2 id="preferences-title">{t('常规与学习偏好', 'General and study preferences')}</h2>
          )}
          <span className="settings-autosave" role="status">
            {saving ? (
              <LoaderCircle size={14} className="spin" />
            ) : saved ? (
              <Check size={14} />
            ) : (
              <Save size={14} />
            )}
            {saving ? t('正在保存') : saved ? t('学习偏好已保存。') : t('自动保存')}
          </span>
        </div>
        {studyOnly ? null : (
          <>
            <PaletteSettings />
            <h3 className="settings-preferences__heading">{t('界面与日常学习')}</h3>
          </>
        )}
        <div className="preference-grid">
          {studyOnly ? null : (
            <label className="preference-control">
              <span>
                <strong>{t('界面语言', 'Interface language')}</strong>
              </span>
              <StudioSelect
                value={locale}
                onValueChange={(selectedValue) => change(selectedValue === 'en' ? 'en' : 'zh-CN')}
              >
                <StudioOption value="zh-CN">{t('简体中文')}</StudioOption>
                <StudioOption value="en">English</StudioOption>
              </StudioSelect>
            </label>
          )}
          {preferences ? (
            <>
              <label className="preference-control">
                <span>
                  <strong>{t('默认播放速度')}</strong>
                  <small>{t('听写与复习的初始速度')}</small>
                </span>
                <StudioSelect
                  value={preferences.playbackRate}
                  disabled={saving}
                  onValueChange={(selectedValue) =>
                    void save({ playbackRate: Number(selectedValue) })
                  }
                >
                  {withCurrent(
                    [0.7, 0.8, 0.85, 0.9, 1, 1.1, 1.15, 1.2, 1.25, 1.3],
                    preferences.playbackRate,
                  ).map((value) => (
                    <StudioOption value={value} key={value}>
                      {value}×
                    </StudioOption>
                  ))}
                </StudioSelect>
              </label>
              <label className="preference-control">
                <span>
                  <strong>{t('默认挖空比例')}</strong>
                  <small>{t('新建挖空练习时的初始比例')}</small>
                </span>
                <StudioSelect
                  value={preferences.defaultClozeRatio}
                  disabled={saving}
                  onValueChange={(selectedValue) =>
                    void save({ defaultClozeRatio: Number(selectedValue) })
                  }
                >
                  {withCurrent([0.15, 0.2, 0.25, 0.4], preferences.defaultClozeRatio).map(
                    (value) => (
                      <StudioOption value={value} key={value}>
                        {Math.round(value * 100)}%
                      </StudioOption>
                    ),
                  )}
                </StudioSelect>
              </label>
              <label className="preference-control">
                <span>
                  <strong>{t('每批复习数量')}</strong>
                  <small>{t('一次打开的到期卡片')}</small>
                </span>
                <StudioSelect
                  value={preferences.reviewBatchSize}
                  disabled={saving}
                  onValueChange={(selectedValue) =>
                    void save({ reviewBatchSize: Number(selectedValue) })
                  }
                >
                  {reviewBatchOptions(preferences.reviewBatchSize).map((value) => (
                    <StudioOption value={value} key={value}>
                      {t('{0} 张', '{0} cards', [value])}
                    </StudioOption>
                  ))}
                </StudioSelect>
              </label>
              <div className="preference-control">
                <span>
                  <strong id="draft-autosave-title">{t('自动保存草稿')}</strong>
                  <small>{t('输入变化后保存作答位置')}</small>
                </span>
                <PreferenceSwitch
                  labelledBy="draft-autosave-title"
                  checked={preferences.autoSave}
                  disabled={saving}
                  onToggle={() => void save({ autoSave: !preferences.autoSave })}
                />
              </div>
            </>
          ) : null}
          <div className="preference-control">
            <span>
              <strong id="default-sentence-mode">{t('默认逐句听写模式')}</strong>
            </span>
            <PreferenceSwitch
              labelledBy="default-sentence-mode"
              checked={sentenceMode}
              onToggle={() => {
                writeSentenceMode(!sentenceMode);
                setSentenceMode(!sentenceMode);
              }}
            />
          </div>
        </div>
        {plan ? <WorkloadSettings settings={plan} onSave={savePlan} /> : null}
        {loading ? (
          <LoadingState label={t('正在读取学习偏好…', 'Loading study preferences…')} />
        ) : null}
        {error ? <ErrorState message={t(error)} onRetry={() => void load()} /> : null}
        {planError ? <ErrorState message={t(planError)} onRetry={() => void loadPlan()} /> : null}
      </section>
      {studyOnly ? null : <ProcessingDefaultsSettings />}
    </div>
  );
}

function withCurrent(options: number[], current: number) {
  return [...new Set([...options, current])].sort((a, b) => a - b);
}
