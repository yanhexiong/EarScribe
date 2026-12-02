import { Eye, EyeOff } from 'lucide-react';
import { useState, type ComponentPropsWithRef } from 'react';
import { useCopy } from '../i18n/context';

export function StudioPassword({
  autoComplete = 'off',
  value,
  disabled,
  onChange,
  ...input
}: Omit<ComponentPropsWithRef<'input'>, 'type'>) {
  const t = useCopy();
  const [visible, setVisible] = useState(false);
  const canReveal = typeof value === 'string' && value.length > 0;
  const reveal = visible && canReveal && !disabled;
  return (
    <span className="studio-field-action">
      <input
        {...input}
        autoComplete={autoComplete}
        type={reveal ? 'text' : 'password'}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          if (!event.target.value) setVisible(false);
          onChange?.(event);
        }}
      />
      {canReveal ? (
        <button
          type="button"
          className="studio-field-action__button"
          aria-label={reveal ? t('隐藏内容', 'Hide value') : t('显示内容', 'Show value')}
          disabled={disabled}
          onClick={() => setVisible(!visible)}
        >
          {reveal ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
        </button>
      ) : null}
    </span>
  );
}
