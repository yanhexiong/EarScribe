import { StudioSelect, StudioOption } from './studio-select';
import { processingRequest } from '../api/processing';
import { Check, LoaderCircle, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { SegmentMetadata, TextCleanupRule, TextProcessingConfig } from '@listening/contracts';
import { useCopy } from '../i18n/context';
import './text-processing-settings.css';

interface TextProcessingPreview {
  bodyText: string;
  metadata: SegmentMetadata[];
  warnings: string[];
}

function makeRule(): TextCleanupRule {
  return {
    id: 'cleanup-' + crypto.randomUUID().replaceAll('-', ''),
    name: '开场白转元数据',
    enabled: true,
    scope: 'document_start',
    match: { type: 'prefix', text: '' },
    metadataKey: 'opening',
  };
}

export function TextProcessingSettings({
  labelledBy,
  config,
  disabled,
  onSave,
}: {
  labelledBy: string;
  config: TextProcessingConfig;
  disabled: boolean;
  onSave: (rules: TextCleanupRule[]) => Promise<TextProcessingConfig>;
}) {
  const t = useCopy();
  const [rules, setRules] = useState(config.rules);
  const [saving, setSaving] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [draftText, setDraftText] = useState('');
  const [preview, setPreview] = useState<TextProcessingPreview | null>(null);

  const dirty = JSON.stringify(rules) !== JSON.stringify(config.rules);

  async function save() {
    if (disabled || saving) return;
    const invalidRule = rules.find(
      (rule) =>
        !rule.name.trim() ||
        !rule.metadataKey.trim() ||
        (rule.match.type === 'prefix' && !rule.match.text?.trim()) ||
        (rule.match.type === 'leading_lines' &&
          (!Number.isInteger(rule.match.lineCount) || (rule.match.lineCount ?? 0) < 1)),
    );
    if (invalidRule) {
      setError(
        invalidRule.match.type === 'prefix' && !invalidRule.match.text?.trim()
          ? t('“{0}”需要填写开头匹配文字。', 'Enter an opening text match for “{0}”.', [
              invalidRule.name || t('未命名规则'),
            ])
          : invalidRule.match.type === 'leading_lines' && !invalidRule.match.lineCount
            ? t('“{0}”需要设置至少 1 行。', 'Set at least one line for “{0}”.', [
                invalidRule.name || t('未命名规则'),
              ])
            : '每条规则都需要填写名称和元数据字段名。',
      );
      return;
    }
    setSaving(true);
    setError('');
    setStatus('');
    try {
      const saved = await onSave(rules);
      setRules((current) => (current === rules ? saved.rules : current));
      setStatus('开场内容清洗规则已保存；新导入材料会使用这套设置。已有材料需在材料页重新处理。');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存开场内容清洗规则失败。');
    } finally {
      setSaving(false);
    }
  }

  async function previewDraft() {
    if (previewing) return;
    if (!draftText.trim()) {
      setError('请先填写一段原始文字，再生成预览。');
      return;
    }
    setPreviewing(true);
    setError('');
    setStatus('');
    try {
      setPreview(
        await processingRequest<TextProcessingPreview>('/text-processing/preview', {
          method: 'POST',
          body: JSON.stringify({
            text: draftText,
            split: false,
            config: { rules },
          }),
        }),
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '生成清洗预览失败。');
      setPreview(null);
    } finally {
      setPreviewing(false);
    }
  }

  function updateRule(ruleId: string, patch: Partial<TextCleanupRule>) {
    setRules((current) =>
      current.map((rule) => (rule.id === ruleId ? { ...rule, ...patch } : rule)),
    );
    setStatus('');
  }

  function updateMatch(ruleId: string, update: Partial<TextCleanupRule['match']>) {
    setRules((current) =>
      current.map((rule) =>
        rule.id === ruleId ? { ...rule, match: { ...rule.match, ...update } } : rule,
      ),
    );
    setStatus('');
  }

  function addRule() {
    setRules((current) => [...current, makeRule()]);
    setStatus('');
  }

  function deleteRule(ruleId: string) {
    setRules((current) => current.filter((rule) => rule.id !== ruleId));
    setStatus('');
  }

  return (
    <section className="text-processing-settings" aria-labelledby={labelledBy}>
      <div className="text-processing-settings__heading">
        <p>{t('将固定开场信息提取为元数据，并从正文中移除。')}</p>
        <span className="text-processing-settings__version">
          {t('配置 v{0}', 'Config v{0}', [config.version])}
        </span>
      </div>

      <p className="text-processing-settings__note">
        {t(
          '原始文字会保留；已导入材料不会自动改写，需要重新处理或对齐。时间只使用来源时间或实际对齐结果，不按字数估算。',
        )}
      </p>

      {error ? (
        <div className="text-processing-settings__alert" role="alert">
          {t(error)}
        </div>
      ) : null}
      {status ? (
        <div className="text-processing-settings__status" role="status">
          {t(status)}
        </div>
      ) : null}
      <div className="text-processing-settings__rules">
        {rules.map((rule) => (
          <article className="text-processing-settings__rule" key={rule.id}>
            <div className="text-processing-settings__rule-top">
              <label className="text-processing-settings__field">
                <span>{t('规则名称')}</span>
                <input
                  aria-label={t('规则名称 {0}', 'Rule name {0}', [rule.id])}
                  value={rule.name}
                  onChange={(event) => updateRule(rule.id, { name: event.target.value })}
                  maxLength={120}
                />
              </label>
              <label className="text-processing-settings__toggle text-processing-settings__rule-toggle">
                <input
                  type="checkbox"
                  aria-label={t('启用规则 {0}', 'Enable rule {0}', [rule.id])}
                  checked={rule.enabled}
                  onChange={(event) => updateRule(rule.id, { enabled: event.target.checked })}
                />
                <span>{rule.enabled ? t('已启用') : t('已停用')}</span>
              </label>
              <button
                type="button"
                className="text-processing-settings__icon-button"
                data-tooltip={t('删除规则')}
                aria-label={t('删除规则 {0}', 'Delete rule {0}', [t(rule.name)])}
                onClick={() => deleteRule(rule.id)}
              >
                <Trash2 size={16} />
              </button>
            </div>

            <div className="text-processing-settings__grid">
              <label className="text-processing-settings__field">
                <span>{t('应用范围')}</span>
                <StudioSelect
                  aria-label={t('规则范围 {0}', 'Rule scope {0}', [rule.id])}
                  value={rule.scope}
                  onValueChange={(selectedValue) =>
                    updateRule(rule.id, {
                      scope: selectedValue as TextCleanupRule['scope'],
                    })
                  }
                >
                  <StudioOption value="document_start">{t('整份材料开头')}</StudioOption>
                  <StudioOption value="segment_start">{t('每段开头')}</StudioOption>
                </StudioSelect>
              </label>
              <label className="text-processing-settings__field">
                <span>{t('匹配方式')}</span>
                <StudioSelect
                  aria-label={t('规则类型 {0}', 'Rule type {0}', [rule.id])}
                  value={rule.match.type}
                  onValueChange={(selectedValue) => {
                    const type = selectedValue as TextCleanupRule['match']['type'];
                    updateRule(rule.id, {
                      match:
                        type === 'prefix'
                          ? { type, text: '' }
                          : type === 'leading_lines'
                            ? { type, lineCount: 2 }
                            : { type },
                    });
                  }}
                >
                  <StudioOption value="prefix">{t('开头固定文字')}</StudioOption>
                  <StudioOption value="leading_lines">{t('前 N 行')}</StudioOption>
                  <StudioOption value="speaker_header">{t('说话人／地区标题')}</StudioOption>
                </StudioSelect>
              </label>
              {rule.match.type === 'prefix' ? (
                <label className="text-processing-settings__field text-processing-settings__field--wide">
                  <span>{t('需要从开头提取的固定文字')}</span>
                  <textarea
                    aria-label={t('规则匹配内容 {0}', 'Rule match text {0}', [rule.id])}
                    value={rule.match.text ?? ''}
                    onChange={(event) => updateMatch(rule.id, { text: event.target.value })}
                    rows={2}
                    maxLength={2000}
                  />
                </label>
              ) : null}
              {rule.match.type === 'leading_lines' ? (
                <label className="text-processing-settings__field">
                  <span>{t('提取行数')}</span>
                  <input
                    aria-label={t('规则匹配行数 {0}', 'Rule line count {0}', [rule.id])}
                    type="number"
                    min={1}
                    max={50}
                    step={1}
                    value={rule.match.lineCount ?? 1}
                    onChange={(event) =>
                      updateMatch(rule.id, { lineCount: Number(event.target.value) || 1 })
                    }
                  />
                </label>
              ) : null}
              <label className="text-processing-settings__field">
                <span>{t('元数据字段名')}</span>
                <input
                  aria-label={t('元数据字段名 {0}', 'Metadata key {0}', [rule.id])}
                  value={rule.metadataKey}
                  onChange={(event) => updateRule(rule.id, { metadataKey: event.target.value })}
                  maxLength={80}
                />
              </label>
            </div>
            <code className="text-processing-settings__rule-id">{rule.id}</code>
          </article>
        ))}
      </div>

      <div className="text-processing-settings__actions">
        <button
          type="button"
          className="text-processing-settings__button text-processing-settings__button--quiet"
          onClick={addRule}
        >
          <Plus size={15} />
          {t('新增清洗规则')}
        </button>
        <button
          type="button"
          className="text-processing-settings__button text-processing-settings__button--primary"
          onClick={() => void save()}
          disabled={disabled || saving || !dirty}
        >
          {saving ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />}
          {t('保存清洗配置')}
        </button>
      </div>

      <section className="text-processing-settings__preview" aria-labelledby="text-preview-title">
        <div className="text-processing-settings__preview-heading">
          <div>
            <h3 id="text-preview-title">{t('草稿预览')}</h3>
            <p>{t('用当前未保存的规则检查开场信息提取和清洗后的完整正文。')}</p>
          </div>
          <button
            type="button"
            className="text-processing-settings__button text-processing-settings__button--quiet"
            onClick={() => void previewDraft()}
            disabled={previewing || !draftText.trim()}
          >
            {previewing ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />}
            {t('预览处理结果')}
          </button>
        </div>
        <label className="text-processing-settings__field text-processing-settings__draft-field">
          <span>{t('原始文字')}</span>
          <textarea
            aria-label={t('文本处理预览原文')}
            value={draftText}
            onChange={(event) => setDraftText(event.target.value)}
            placeholder={
              t('节目开场白', 'Programme introduction') +
              '\nHost: Gwen\nThe weather is clear, with light winds.'
            }
            rows={5}
          />
        </label>
        {preview ? (
          <div className="text-processing-settings__result" aria-label={t('文本处理预览结果')}>
            <div className="text-processing-settings__result-columns">
              <section>
                <h4>{t('开场信息')}</h4>
                {preview.metadata.length ? (
                  <dl className="text-processing-settings__metadata">
                    {preview.metadata.map((item) => (
                      <div key={`${item.ruleId}:${item.key}`}>
                        <dt>{item.key}</dt>
                        <dd>{item.value}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="text-processing-settings__muted">{t('未提取元数据。')}</p>
                )}
              </section>
              <section>
                <h4>{t('清洗后的完整正文')}</h4>
                <pre>{preview.bodyText || t('清洗后正文为空。')}</pre>
              </section>
            </div>
            {preview.warnings.length ? (
              <ul className="text-processing-settings__warnings">
                {preview.warnings.map((warning, index) => (
                  <li key={`${index}:${warning}`}>{t(warning)}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </section>
    </section>
  );
}
