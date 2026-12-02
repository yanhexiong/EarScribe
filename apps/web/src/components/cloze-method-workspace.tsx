import { useCopy } from '../i18n/context';
import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import './cloze-method-workspace.css';

export type ClozeMethod = 'manual' | 'automatic';
const methods = [
  { value: 'manual', label: '手动挖空' },
  { value: 'automatic', label: '自动 / AI 挖空' },
] as const;

export function ClozeMethodWorkspace({
  value,
  onChange,
  blankCount,
  generating = false,
  hidden = false,
  manual,
  automatic,
}: {
  value: ClozeMethod;
  onChange: (value: ClozeMethod) => void;
  blankCount: number;
  generating?: boolean;
  hidden?: boolean;
  manual: ReactNode;
  automatic: ReactNode;
}) {
  const t = useCopy();
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  function moveFocus(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    const target =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? methods.length - 1
          : event.key === 'ArrowRight'
            ? (index + 1) % methods.length
            : event.key === 'ArrowLeft'
              ? (index + methods.length - 1) % methods.length
              : null;
    if (target === null) return;
    event.preventDefault();
    onChange(methods[target]!.value);
    tabs.current[target]?.focus();
  }
  return (
    <section className="editor-panel cloze-method-workspace" aria-label={t('挖空工作区')}>
      <div className="cloze-method-workspace__heading">
        <div>
          <h2>
            {t('挖空练习')}{' '}
            <span className="subtle-count" data-testid={hidden ? undefined : 'cloze-blank-count'}>
              {generating
                ? t('生成中…')
                : blankCount
                  ? t('{0} 空', undefined, [blankCount])
                  : t('尚未挖空')}
            </span>
          </h2>
        </div>
      </div>
      <div role="tablist" aria-label={t('挖空方式')} className="cloze-method-tabs">
        {methods.map((method, index) => (
          <button
            className="button button--quiet button--small"
            key={method.value}
            type="button"
            role="tab"
            ref={(element) => {
              tabs.current[index] = element;
            }}
            id={'cloze-tab-' + method.value}
            aria-controls={'cloze-panel-' + method.value}
            aria-selected={value === method.value}
            tabIndex={value === method.value ? 0 : -1}
            onClick={() => onChange(method.value)}
            onKeyDown={(event) => moveFocus(event, index)}
          >
            {t(method.label)}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id="cloze-panel-manual"
        aria-labelledby="cloze-tab-manual"
        className="cloze-method-panel"
        hidden={value !== 'manual'}
        tabIndex={0}
      >
        {manual}
      </div>
      <div
        role="tabpanel"
        id="cloze-panel-automatic"
        aria-labelledby="cloze-tab-automatic"
        className="cloze-method-panel"
        hidden={value !== 'automatic'}
        tabIndex={0}
      >
        {automatic}
      </div>
    </section>
  );
}
