import {
  examPackChannel,
  type ImportChannelId,
  type ImportRule,
  type ImportRuleOptions,
} from '@listening/contracts';
import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { StudioOption, StudioSelect } from '../../components/studio-select';
import { StudioSummary } from '../../components/studio-summary';
import { useCopy } from '../../i18n/context';
import { importRuleApi } from './api';
import { ruleName, summarizeOptions } from './labels';
import { ImportRuleOptionFields } from './option-fields';
import './import-rules.css';

export function ImportRuleSelector({
  channel,
  value,
  onValueChange,
  overrides,
  onOverridesChange,
  disabled,
  manageHref = '/import-rules',
  detectedRuleId,
  targetUrl,
  fileName,
}: {
  channel: ImportChannelId;
  value: string | null;
  onValueChange: (id: string | null) => void;
  overrides: ImportRuleOptions;
  onOverridesChange: (value: ImportRuleOptions) => void;
  disabled?: boolean;
  manageHref?: string;
  detectedRuleId?: string | null;
  targetUrl?: string;
  fileName?: string;
}) {
  const t = useCopy();
  const id = useId();
  const [rules, setRules] = useState<ImportRule[] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void importRuleApi
      .list(controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) setRules(loaded);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, []);

  let target: URL | undefined;
  try {
    if (targetUrl) target = new URL(targetUrl);
  } catch {
    // Link detection can still be in progress while the user types.
  }
  const hostname = target?.hostname.toLowerCase().replace(/\.$/u, '') ?? '';
  const extension = (fileName ?? target?.pathname ?? '')
    .match(/\.([a-z0-9]+)$/iu)?.[1]
    ?.toLowerCase();
  const targetKnown = Boolean(target || fileName);
  const localExamChannel = channel === 'local' ? examPackChannel(fileName) : null;
  const available =
    rules?.filter(({ enabled, match }) => {
      if (
        !enabled ||
        (match.channel !== channel &&
          match.channel !== localExamChannel &&
          (channel !== 'unknown' || targetKnown))
      )
        return false;
      if (!targetKnown) return true;
      const hostMatch = match.hosts?.some((host) =>
        host.startsWith('*.')
          ? hostname === host.slice(2) || hostname.endsWith(host.slice(1))
          : hostname === host,
      );
      return (
        (!match.hosts?.length || hostMatch) &&
        (!match.extensions?.length || (extension && match.extensions.includes(extension)))
      );
    }) ?? [];
  const selected = available.find((rule) => rule.id === value);
  const priority = (rule: ImportRule) =>
    Number(rule.match.channel === localExamChannel) * 8 +
    Number(Boolean(rule.match.hosts?.length)) * 4 +
    Number(Boolean(rule.match.extensions?.length)) * 2 +
    Number(rule.origin === 'custom');
  const defaultRule = targetKnown
    ? available.toSorted((a, b) => priority(b) - priority(a) || a.id.localeCompare(b.id))[0]
    : available.find((rule) => rule.origin === 'builtin' && rule.match.channel === channel);
  const displayed = value
    ? selected
    : detectedRuleId === undefined
      ? defaultRule
      : available.find((rule) => rule.id === detectedRuleId);
  const summary = displayed ? summarizeOptions(displayed.options, t) : '';

  return (
    <div className="import-rule-selector">
      <div className="import-rule-selector__field">
        <label className="field-label" htmlFor={id}>
          {t('导入规则', 'Import rule')}
          <StudioSelect
            id={id}
            value={value ?? ''}
            disabled={disabled || !rules}
            aria-describedby={summary ? id + '-summary' : undefined}
            onValueChange={(next) => onValueChange(next || null)}
          >
            <StudioOption value="">
              {!value && displayed
                ? t('自动匹配 · {0}', 'Auto match · {0}', [ruleName(displayed, t)])
                : t('自动匹配', 'Match automatically')}
            </StudioOption>
            {value && !selected && rules ? (
              <StudioOption value={value} disabled>
                {t('当前规则不可用', 'Selected rule is unavailable')}
              </StudioOption>
            ) : null}
            {available.map((rule) => (
              <StudioOption key={rule.id} value={rule.id}>
                {ruleName(rule, t)}
              </StudioOption>
            ))}
          </StudioSelect>
        </label>
        <Link className="text-link" to={manageHref}>
          {t('管理规则', 'Manage rules')}
        </Link>
      </div>
      {summary ? (
        <p id={id + '-summary'} aria-live="polite">
          {summary}
        </p>
      ) : null}
      {error ? (
        <p role="status" className="inline-error">
          {t(
            '无法读取导入规则，仍可使用自动识别。',
            'Could not load import rules. Automatic detection remains available.',
          )}
        </p>
      ) : null}
      <details className="import-rules-overrides">
        <StudioSummary>{t('微调本次参数', 'Override for this import')}</StudioSummary>
        <ImportRuleOptionFields
          value={overrides}
          onChange={onOverridesChange}
          disabled={disabled}
          inherit
        />
      </details>
    </div>
  );
}
