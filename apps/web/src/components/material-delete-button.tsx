import { useCopy } from '../i18n/context';
import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, Trash2 } from 'lucide-react';
import type { MaterialDeletionImpact } from '@listening/contracts';
import { processingRequest } from '../api/processing';
import './material-delete-button.css';

export function MaterialDeleteButton({
  materialId,
  title,
  onDeleted,
  compact = false,
}: {
  materialId: string;
  title: string;
  onDeleted: () => void;
  compact?: boolean;
}) {
  const t = useCopy();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [impact, setImpact] = useState<MaterialDeletionImpact | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!open) return;
    dialog.current?.showModal();
    const controller = new AbortController();
    setImpact(null);
    setError('');
    void processingRequest<MaterialDeletionImpact>(
      `/materials/${encodeURIComponent(materialId)}/deletion-impact`,
      { signal: controller.signal },
    )
      .then((value) => {
        if (!controller.signal.aborted) setImpact(value);
      })
      .catch((reason) => {
        if (!controller.signal.aborted)
          setError(reason instanceof Error ? reason.message : '无法读取材料关联信息');
      });
    return () => controller.abort();
  }, [open, materialId, reload]);
  function close() {
    if (busy) return;
    dialog.current?.close();
    setOpen(false);
  }
  async function remove() {
    if (!impact || busy) return;
    setBusy(true);
    setError('');
    try {
      await processingRequest(`/materials/${encodeURIComponent(materialId)}`, { method: 'DELETE' });
      dialog.current?.close();
      setOpen(false);
      onDeleted();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '删除失败，请重试');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className={
          compact
            ? 'icon-button material-delete-trigger'
            : 'button button--danger-quiet material-delete-trigger'
        }
        aria-label={t('删除材料：{0}', undefined, [title])}
        data-tooltip={t('删除材料')}
        onClick={(event) => {
          event.stopPropagation();
          setOpen(true);
        }}
      >
        <Trash2 size={16} />
        {compact ? null : t('删除材料')}
      </button>
      {open ? (
        <dialog
          ref={dialog}
          className="material-delete-dialog"
          aria-labelledby={`delete-title-${materialId}`}
          onCancel={(event) => {
            event.preventDefault();
            close();
          }}
        >
          <h2 id={`delete-title-${materialId}`}>{t('删除这份材料？')}</h2>
          <p className="material-delete-dialog__title">{title}</p>
          {impact ? (
            <>
              <p>
                {t(
                  '材料将从材料库移除，并停止相关处理任务。原音频、已提交答卷、首次分数和错词历史会保留。',
                )}
              </p>
              <dl className="material-delete-dialog__impact">
                <div>
                  <dt>{t('关联练习')}</dt>
                  <dd>{t('{0} 份', undefined, [impact.exerciseCount])}</dd>
                </div>
                <div>
                  <dt>{t('合集单元')}</dt>
                  <dd>{t('{0} 个', undefined, [impact.bookshelfUnitCount])}</dd>
                </div>
                <div>
                  <dt>{t('进行中的听写')}</dt>
                  <dd>{t('{0} 个', undefined, [impact.activeSessionCount])}</dd>
                </div>
              </dl>
              {impact.bookshelfUnitCount || impact.pendingPlanTaskCount ? (
                <p>{t('关联合集单元和未完成计划将不可继续开始这份材料。')}</p>
              ) : null}
              {impact.activeSessionCount ? (
                <p>{t('进行中的听写会结束；此前已提交的答案仍然保留。')}</p>
              ) : null}
            </>
          ) : !error ? (
            <p role="status">{t('正在检查关联内容…')}</p>
          ) : null}
          {error ? (
            <p role="alert" className="material-delete-dialog__error">
              {t(error)}
              {!impact ? (
                <button
                  type="button"
                  className="text-link"
                  onClick={() => setReload((value) => value + 1)}
                >
                  {t('重试')}
                </button>
              ) : null}
            </p>
          ) : null}
          <div className="material-delete-dialog__actions">
            <button
              type="button"
              className="button button--outline"
              disabled={busy}
              onClick={close}
              autoFocus
            >
              {t('取消')}
            </button>
            <button
              type="button"
              className="button button--danger"
              disabled={busy || !impact}
              onClick={() => void remove()}
            >
              {busy ? <LoaderCircle size={15} className="spin" /> : <Trash2 size={15} />}
              {busy ? t('正在删除…') : t('确认删除材料')}
            </button>
          </div>
        </dialog>
      ) : null}
    </>
  );
}
