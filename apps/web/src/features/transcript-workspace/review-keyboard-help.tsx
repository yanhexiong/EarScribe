import { shortcutActions } from '@listening/contracts';
import { useShortcutOverrides } from '../../lib/shortcut-settings';
import { actionShortcuts, shortcutName } from '../../lib/shortcuts';
import { useCopy } from '../../i18n/context';
import { useEffect, useRef } from 'react';
import { CircleHelp, X } from 'lucide-react';
import './review-dialog.css';

export function ReviewKeyboardHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useCopy();
  const dialog = useRef<HTMLDialogElement>(null);
  const overrides = useShortcutOverrides();

  // A delayed native close event can arrive after the help has been reopened.
  useEffect(() => {
    if (open) dialog.current?.showModal();
    else if (dialog.current?.open) dialog.current.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      className="review-completion-dialog review-shortcut-dialog"
      aria-label={t('快捷键帮助')}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="review-current-editor__heading">
        <h2>
          <CircleHelp size={18} />
          {t(' 快捷键')}
        </h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t('关闭快捷键帮助')}
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </div>
      <dl>
        {shortcutActions
          .filter((action) => action.startsWith('transcript.'))
          .map((action) => {
            const keys = actionShortcuts(action, overrides);
            return keys ? (
              <div key={action}>
                <dt>{keys}</dt>
                <dd>{shortcutName(action, t)}</dd>
              </div>
            ) : null;
          })}
        <div>
          <dt>{t('Ctrl+点击 / Shift+点击')}</dt>
          <dd>{t('多选句子；Esc 取消选择')}</dd>
        </div>
        <div>
          <dt>{t('右键 或 Shift+F10')}</dt>
          <dd>{t('句子操作菜单')}</dd>
        </div>
      </dl>
      <button className="button button--outline button--small" type="button" onClick={onClose}>
        {t('关闭')}
      </button>
    </dialog>
  );
}
