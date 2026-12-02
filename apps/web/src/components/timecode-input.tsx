import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useCopy } from '../i18n/context';
import { formatTimecode, parseTimecode } from '../lib/timecode';
import './timecode-input.css';

export interface TimecodeInputProps {
  valueMs: number | null;
  onChange: (milliseconds: number | null) => void;
  label: string;
  /** Shorter on-screen label when the surrounding panel already gives context. */
  visibleLabel?: string;
  disabled?: boolean;
  onValidityChange?: (valid: boolean) => void;
  resetToken?: number;
}

export function TimecodeInput({
  valueMs,
  onChange,
  label,
  visibleLabel,
  disabled = false,
  onValidityChange,
  resetToken,
}: TimecodeInputProps) {
  const t = useCopy();
  const [draft, setDraft] = useState(() => formatTimecode(valueMs));
  const [error, setError] = useState('');
  const editing = useRef(false);
  const skipNextBlur = useRef(false);
  const errorId = useId();
  const validityCallback = useRef(onValidityChange);
  validityCallback.current = onValidityChange;

  useEffect(() => {
    if (editing.current) return;
    setDraft(formatTimecode(valueMs));
    setError('');
    validityCallback.current?.(true);
  }, [valueMs, resetToken]);

  function commitDraft(): boolean {
    const input = draft.trim();
    const milliseconds = input === '' ? null : parseTimecode(input);
    if (input !== '' && milliseconds === null) {
      setError('请输入有效时间码，例如 1:23.456 或 1:02:03.456。');
      onValidityChange?.(false);
      return false;
    }
    setError('');
    onValidityChange?.(true);
    setDraft(formatTimecode(milliseconds));
    if (milliseconds !== valueMs) onChange(milliseconds);
    return true;
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!commitDraft()) return;
      skipNextBlur.current = true;
      editing.current = false;
      event.currentTarget.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      skipNextBlur.current = true;
      editing.current = false;
      setDraft(formatTimecode(valueMs));
      setError('');
      onValidityChange?.(true);
      event.currentTarget.blur();
    }
  }

  return (
    <label className="timecode-input">
      <span>{t(visibleLabel ?? label)}</span>
      <input
        type="text"
        inputMode="text"
        autoComplete="off"
        spellCheck={false}
        aria-label={t(label)}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : undefined}
        value={draft}
        disabled={disabled}
        onFocus={() => {
          editing.current = true;
        }}
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          onValidityChange?.(next.trim() === '' || parseTimecode(next) !== null);
          if (next.trim() === '' || parseTimecode(next) !== null) setError('');
        }}
        onKeyDown={handleKeyDown}
        onBlur={() => {
          if (skipNextBlur.current) {
            skipNextBlur.current = false;
            return;
          }
          editing.current = false;
          commitDraft();
        }}
      />
      {error ? (
        <span className="timecode-input__error" id={errorId} role="alert">
          {t(error)}
        </span>
      ) : null}
    </label>
  );
}
