import { Check, LoaderCircle, X } from 'lucide-react';
import type { ModelTestResult } from '../../api/model-settings-api';
import { useCopy } from '../../i18n/context';

export type ConnectionTestState =
  { state: 'running'; controller: AbortController } | { state: 'done'; result: ModelTestResult };

/** The outcome of a connection test, worded and marked so it does not rely on colour. */
export function ConnectionTestLine({
  test,
  timeoutSeconds,
  className,
}: {
  test: ConnectionTestState;
  timeoutSeconds: number;
  className: string;
}) {
  const t = useCopy();
  if (test.state === 'running')
    return (
      <p className={className} role="status">
        <LoaderCircle size={14} className="spin" />
        {t('正在测试，最多等 {0} 秒', 'Testing, up to {0} seconds', [timeoutSeconds])}
      </p>
    );
  const { result } = test;
  return (
    <p className={className + (result.ok ? ' is-ok' : ' is-error')} role="status">
      {result.ok ? <Check size={14} /> : <X size={14} />}
      {result.ok ? t('通过', 'Passed') : t('未通过', 'Failed')}
      {result.durationMs > 0
        ? t('，用时 {0} 秒', ' in {0} seconds', [(result.durationMs / 1000).toFixed(1)])
        : ''}
      {t('。', '. ')}
      {t(result.message)}
    </p>
  );
}
