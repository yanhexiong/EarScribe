import { useCopy } from '../../i18n/context';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  Check,
  Copy,
  Eraser,
  Languages,
  LocateFixed,
  Merge,
  PencilLine,
  Play,
  RotateCcw,
  SquareX,
  Trash2,
  X,
} from 'lucide-react';
import './review-sentence-menu.css';

export interface ReviewSentenceMenuTarget {
  /** One id for a sentence menu, several for a menu over the selected rows. */
  ids: string[];
  /** Ordinal of the right-clicked sentence. */
  ordinal: number;
  /** True when every targeted sentence is excluded. */
  excluded: boolean;
  confirmed: boolean;
  /** At least one targeted sentence has Chinese in its source text. */
  chinese: boolean;
  /** The table shows a filtered list, so the row can be located in the full list. */
  filtered: boolean;
  /** Viewport coordinates of the pointer, or of the row when opened from the keyboard. */
  x: number;
  y: number;
}

export interface ReviewSentenceMenuActions {
  onPlay: () => void;
  onReveal: () => void;
  onConfirm: () => void;
  onEdit: () => void;
  onCopy: () => void;
  onMergePrevious: () => void;
  onMergeNext: () => void;
  onToggleExcluded: () => void;
  onClearTime: () => void;
  onDelete: () => void;
  onClearSelection: () => void;
  onCleanChinese: () => void;
}

/** Right-click menu for one sentence or the selected rows, shared by the table and timeline. */
export function ReviewSentenceMenu({
  target,
  canMergePrevious,
  canMergeNext,
  canConfirm,
  canDelete,
  onClose,
  ...actions
}: ReviewSentenceMenuActions & {
  target: ReviewSentenceMenuTarget;
  canMergePrevious: boolean;
  canMergeNext: boolean;
  canConfirm: boolean;
  canDelete: boolean;
  onClose: (restoreFocus: boolean) => void;
}) {
  const t = useCopy();
  const menu = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: target.x, top: target.y });
  const count = target.ids.length;
  const bulk = count > 1;

  // Keep the whole menu on screen; open upwards or leftwards near the edges.
  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    const { width, height } = element.getBoundingClientRect();
    const margin = 8;
    setPosition({
      left: Math.max(margin, Math.min(target.x, innerWidth - width - margin)),
      top:
        target.y + height + margin > innerHeight ? Math.max(margin, target.y - height) : target.y,
    });
    element.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();
  }, [target]);

  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) onClose(false);
    };
    const close = () => onClose(false);
    document.addEventListener('pointerdown', closeOutside, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    // Scrolling the table or the page moves the row away from the menu.
    document.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
      document.removeEventListener('scroll', close, true);
    };
  }, [onClose]);

  function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
    // The workspace shortcuts must not see keys pressed inside the menu.
    event.stopPropagation();
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      onClose(true);
      return;
    }
    const items = [
      ...(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ??
        []),
    ];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === 'ArrowDown'
        ? items[(index + 1) % items.length]
        : event.key === 'ArrowUp'
          ? items[(index - 1 + items.length) % items.length]
          : event.key === 'Home'
            ? items[0]
            : event.key === 'End'
              ? items.at(-1)
              : null;
    if (!next) return;
    event.preventDefault();
    next.focus();
  }

  const item = (
    label: ReactNode,
    action: () => void,
    { disabled = false, restoreFocus = true, destructive = false, shortcut = '' } = {},
  ) => (
    <button
      type="button"
      role="menuitem"
      className={destructive ? 'is-destructive' : undefined}
      disabled={disabled}
      onClick={() => {
        onClose(restoreFocus);
        action();
      }}
    >
      {label}
      {shortcut ? <kbd>{shortcut}</kbd> : null}
    </button>
  );

  return (
    <div
      ref={menu}
      className="review-sentence-menu"
      role="menu"
      aria-label={
        bulk
          ? t('选中的 {0} 句操作', undefined, [count])
          : t('第 {0} 句操作', undefined, [target.ordinal])
      }
      style={position}
      onKeyDown={moveFocus}
      onContextMenu={(event) => event.preventDefault()}
    >
      {bulk ? (
        <>
          <p className="review-sentence-menu__title">{t('已选中 {0} 句', undefined, [count])}</p>
          {item(
            <>
              <Check size={14} aria-hidden="true" />
              {t(' 确认选中的 {0} 句', undefined, [count])}
            </>,
            actions.onConfirm,
            { disabled: !canConfirm },
          )}
          {item(
            target.excluded ? (
              <>
                <RotateCcw size={14} aria-hidden="true" />
                {t(' 恢复选中的 {0} 句', undefined, [count])}
              </>
            ) : (
              <>
                <X size={14} aria-hidden="true" />
                {t(' 排除选中的 {0} 句', undefined, [count])}
              </>
            ),
            actions.onToggleExcluded,
          )}
          {item(
            <>
              <Eraser size={14} aria-hidden="true" />
              {t(' 清除选中句子的时间')}
            </>,
            actions.onClearTime,
          )}
          {target.chinese
            ? item(
                <>
                  <Languages size={14} aria-hidden="true" />
                  {t(' 清理选中句子里的中文')}
                </>,
                actions.onCleanChinese,
              )
            : null}
          {item(
            <>
              <SquareX size={14} aria-hidden="true" />
              {t(' 取消选择')}
            </>,
            actions.onClearSelection,
            { shortcut: 'Esc' },
          )}
          <hr />
          {item(
            <>
              <Trash2 size={14} aria-hidden="true" />
              {t(' 删除选中的 {0} 句', undefined, [count])}
            </>,
            actions.onDelete,
            { disabled: !canDelete, destructive: true, shortcut: 'Del' },
          )}
        </>
      ) : (
        <>
          {item(
            <>
              <Play size={14} aria-hidden="true" />
              {t(' 从这句开始播放')}
            </>,
            actions.onPlay,
            { shortcut: 'R' },
          )}
          {target.filtered
            ? item(
                <>
                  <LocateFixed size={14} aria-hidden="true" />
                  {t(' 在全部句子中定位')}
                </>,
                actions.onReveal,
              )
            : null}
          <hr />
          {item(
            <>
              <Check size={14} aria-hidden="true" />{' '}
              {target.confirmed ? t('已确认') : t('确认这句')}
            </>,
            actions.onConfirm,
            { disabled: !canConfirm, shortcut: 'Enter' },
          )}
          {item(
            <>
              <PencilLine size={14} aria-hidden="true" />
              {t(' 编辑文字')}
            </>,
            actions.onEdit,
            { restoreFocus: false },
          )}
          {item(
            <>
              <Copy size={14} aria-hidden="true" />
              {t(' 复制原文')}
            </>,
            actions.onCopy,
          )}
          {target.chinese
            ? item(
                <>
                  <Languages size={14} aria-hidden="true" />
                  {t(' 把中文移出原文')}
                </>,
                actions.onCleanChinese,
              )
            : null}
          <hr />
          {item(
            <>
              <Merge size={14} aria-hidden="true" />
              {t(' 合并上一句')}
            </>,
            actions.onMergePrevious,
            { disabled: !canMergePrevious },
          )}
          {item(
            <>
              <Merge size={14} aria-hidden="true" />
              {t(' 合并下一句')}
            </>,
            actions.onMergeNext,
            { disabled: !canMergeNext, shortcut: 'M' },
          )}
          {item(
            <>
              <Eraser size={14} aria-hidden="true" />
              {t(' 清除时间')}
            </>,
            actions.onClearTime,
          )}
          {item(
            target.excluded ? (
              <>
                <RotateCcw size={14} aria-hidden="true" />
                {t(' 恢复句子')}
              </>
            ) : (
              <>
                <X size={14} aria-hidden="true" />
                {t(' 排除句子')}
              </>
            ),
            actions.onToggleExcluded,
          )}
          <hr />
          {item(
            <>
              <Trash2 size={14} aria-hidden="true" />
              {t(' 删除句子')}
            </>,
            actions.onDelete,
            { disabled: !canDelete, destructive: true, shortcut: 'Del' },
          )}
        </>
      )}
    </div>
  );
}
