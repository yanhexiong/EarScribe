import { Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useCopy } from '../../i18n/context';
import { StudioPassword } from '../../components/studio-password';

export function CredentialField({
  configured,
  value,
  clearPending,
  disabled,
  onChange,
  onClear,
  onUndoClear,
}: {
  configured: boolean;
  value: string;
  clearPending?: boolean;
  disabled?: boolean;
  onChange: (value: string) => void;
  onClear: () => void;
  onUndoClear?: () => void;
}) {
  const t = useCopy();
  const [replacing, setReplacing] = useState(false);
  const focusReplacement = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!focusReplacement.current) return;
    input.current?.focus();
    focusReplacement.current = false;
  }, [replacing]);

  const savedOnly = configured && !replacing && value === '';
  return (
    <div className="provider-dialog__field-stack">
      <div className="credential-field__heading">
        <span>{t('API 密钥', 'API key')}</span>
        {configured && !clearPending ? (
          <span className="key-state is-saved" role="status">
            <Check size={13} aria-hidden="true" />
            {t('密钥已保存', 'Key saved')}
          </span>
        ) : null}
      </div>
      {!clearPending && !savedOnly ? (
        <div className="field-label">
          <StudioPassword
            ref={input}
            aria-label={t('API 密钥', 'API key')}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            placeholder={t('粘贴服务商给你的密钥', 'Paste your provider’s API key')}
            spellCheck={false}
            disabled={disabled}
          />
        </div>
      ) : null}
      {configured ? (
        <div className="provider-dialog__key-action">
          {clearPending ? (
            <>
              {t('保存后会清除已保存的密钥。', 'Saving will clear the stored key.')}
              <button
                type="button"
                className="provider-dialog__undo"
                disabled={disabled}
                onClick={onUndoClear}
              >
                {t('撤销', 'Undo')}
              </button>
            </>
          ) : (
            <>
              {savedOnly ? (
                <button
                  type="button"
                  className="button button--quiet button--small"
                  disabled={disabled}
                  onClick={() => {
                    focusReplacement.current = true;
                    setReplacing(true);
                  }}
                >
                  {t('更换密钥', 'Replace key')}
                </button>
              ) : null}
              <button type="button" className="plain-danger" disabled={disabled} onClick={onClear}>
                {t('清除密钥', 'Clear key')}
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
