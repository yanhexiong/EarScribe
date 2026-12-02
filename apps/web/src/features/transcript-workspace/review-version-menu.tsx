import { StudioSummary } from '../../components/studio-summary';
import { useLanguage } from '../../i18n/context';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MaterialDetail, MaterialRevisionSummary } from '@listening/contracts';
import { useApi } from '../../api/context';
import { revisionCatalogApi } from '../../api/proposed';
import { InlineTextDiff } from '../../components/inline-text-diff';
import './review-version-menu.css';

interface ReviewVersionMenuProps {
  materialId: string;
  revisionId: string;
  revisionNumber: number;
  dirty: boolean;
  onSaveAndSwitchRevision: (revisionId: string) => Promise<boolean>;
  onDiscardAndSwitchRevision: (revisionId: string) => void;
}

type Comparison = {
  target: MaterialDetail;
  current: MaterialDetail;
};

export function ReviewVersionMenu({
  materialId,
  revisionId,
  revisionNumber,
  dirty,
  onSaveAndSwitchRevision,
  onDiscardAndSwitchRevision,
}: ReviewVersionMenuProps) {
  const { locale, t } = useLanguage();
  const api = useApi();
  const menu = useRef<HTMLDetailsElement>(null);
  const switchDialog = useRef<HTMLDialogElement>(null);
  const comparisonDialog = useRef<HTMLDialogElement>(null);
  const [revisions, setRevisions] = useState<MaterialRevisionSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [switchError, setSwitchError] = useState('');
  const [targetRevisionId, setTargetRevisionId] = useState('');
  const [saving, setSaving] = useState(false);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [comparing, setComparing] = useState(false);
  const [compareError, setCompareError] = useState('');
  const comparisonRequest = useRef(0);
  const revisionListRequest = useRef(0);
  const revisionListController = useRef<AbortController | null>(null);

  const loadRevisions = useCallback(async () => {
    revisionListController.current?.abort();
    const controller = new AbortController();
    revisionListController.current = controller;
    const request = ++revisionListRequest.current;
    setLoading(true);
    setListError('');
    try {
      const result = await revisionCatalogApi.list(materialId, controller.signal);
      if (request === revisionListRequest.current && !controller.signal.aborted)
        setRevisions(result);
    } catch (reason) {
      if (request === revisionListRequest.current && !controller.signal.aborted)
        setListError(reason instanceof Error ? reason.message : '版本列表暂时无法读取。');
    } finally {
      if (request === revisionListRequest.current && !controller.signal.aborted) {
        revisionListController.current = null;
        setLoading(false);
      }
    }
  }, [materialId]);

  useEffect(() => {
    setRevisions([]);
    setListError('');
    if (menu.current?.open) void loadRevisions();
    else setLoading(false);
    return () => {
      revisionListController.current?.abort();
      revisionListController.current = null;
      revisionListRequest.current += 1;
    };
  }, [loadRevisions, revisionId]);

  useEffect(() => {
    setComparison(null);
    setCompareError('');
    return () => {
      comparisonRequest.current += 1;
    };
  }, [materialId, revisionId]);

  useEffect(() => {
    if (targetRevisionId) switchDialog.current?.showModal();
    else if (switchDialog.current?.open) switchDialog.current.close();
  }, [targetRevisionId]);

  useEffect(() => {
    if (comparison) comparisonDialog.current?.showModal();
    else if (comparisonDialog.current?.open) comparisonDialog.current.close();
  }, [comparison]);

  function requestSwitch(id: string) {
    if (id === revisionId) return;
    menu.current && (menu.current.open = false);
    setSwitchError('');
    if (dirty) setTargetRevisionId(id);
    else onDiscardAndSwitchRevision(id);
  }

  async function saveAndSwitch() {
    if (!targetRevisionId || saving) return;
    setSaving(true);
    setSwitchError('');
    try {
      if (await onSaveAndSwitchRevision(targetRevisionId)) setTargetRevisionId('');
      else setSwitchError('保存失败，仍停留在当前版本。');
    } catch (reason) {
      setSwitchError(reason instanceof Error ? reason.message : '保存失败，仍停留在当前版本。');
    } finally {
      setSaving(false);
    }
  }

  function discardAndSwitch() {
    if (!targetRevisionId) return;
    onDiscardAndSwitchRevision(targetRevisionId);
    setSwitchError('');
    setTargetRevisionId('');
  }

  async function compareWith(id: string) {
    if (id === revisionId) return;
    menu.current && (menu.current.open = false);
    const request = ++comparisonRequest.current;
    setComparison(null);
    setComparing(true);
    setCompareError('');
    try {
      const [current, target] = await Promise.all([
        api.getMaterial(materialId, revisionId),
        api.getMaterial(materialId, id),
      ]);
      if (request === comparisonRequest.current) setComparison({ current, target });
    } catch (reason) {
      if (request === comparisonRequest.current)
        setCompareError(reason instanceof Error ? reason.message : '无法读取已保存版本进行对比。');
    } finally {
      if (request === comparisonRequest.current) setComparing(false);
    }
  }

  const active = revisions.find((revision) => revision.id === revisionId);
  const comparisonRows = comparison
    ? Array.from(
        { length: Math.max(comparison.current.segments.length, comparison.target.segments.length) },
        (_, index) => ({
          ordinal: index + 1,
          current: comparison.current.segments[index]?.text ?? '',
          target: comparison.target.segments[index]?.text ?? '',
        }),
      )
    : [];

  return (
    <>
      <details
        className="review-version-menu"
        ref={menu}
        onToggle={(event) => {
          if (event.currentTarget.open) void loadRevisions();
          else {
            revisionListController.current?.abort();
            revisionListController.current = null;
            revisionListRequest.current += 1;
            setLoading(false);
          }
        }}
      >
        <StudioSummary className="button button--quiet button--small">
          {t('版本 v')}
          {active?.revisionNumber ?? revisionNumber}
        </StudioSummary>
        <div className="review-version-menu__panel">
          <div className="review-version-menu__heading">
            <strong>{t('文稿版本')}</strong>
            {loading ? (
              <span>{t('正在读取…')}</span>
            ) : (
              <span>{t('{0} 个已保存版本', undefined, [revisions.length])}</span>
            )}
          </div>
          {listError ? (
            <p className="review-version-menu__error" role="alert">
              {t(listError)}
            </p>
          ) : null}
          {revisions.map((revision) => (
            <div className="review-version-menu__row" key={revision.id}>
              <div>
                <strong>v{revision.revisionNumber}</strong>
                <span>
                  {revision.status === 'ready'
                    ? t('已发布')
                    : revision.status === 'needs_review'
                      ? t('待校对')
                      : revision.status === 'archived'
                        ? t('已归档')
                        : t('草稿')}
                </span>
                <time dateTime={revision.createdAt}>
                  {new Date(revision.createdAt).toLocaleString(locale, {
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </time>
              </div>
              <button
                type="button"
                className="text-link"
                disabled={revision.id === revisionId || saving}
                onClick={() => requestSwitch(revision.id)}
              >
                {revision.id === revisionId ? t('当前') : t('切换')}
              </button>
              <button
                type="button"
                className="text-link"
                disabled={revision.id === revisionId || comparing}
                onClick={() => void compareWith(revision.id)}
              >
                {t('对比')}
              </button>
            </div>
          ))}
          {!loading && revisions.length === 0 && !listError ? (
            <p className="review-version-menu__empty">{t('当前还没有保存的文稿版本。')}</p>
          ) : null}
        </div>
      </details>
      {comparing ? (
        <span className="review-version-menu__status" role="status">
          {t('正在载入已保存版本对比…')}
        </span>
      ) : null}
      {compareError ? (
        <span className="review-version-menu__error" role="alert">
          {t(compareError)}
        </span>
      ) : null}

      <dialog
        ref={switchDialog}
        className="review-version-dialog"
        aria-label={t('切换文稿版本')}
        onClose={() => setTargetRevisionId('')}
      >
        <h2>{t('当前修改尚未保存')}</h2>
        <p>{t('保存后再切换，或放弃当前修改并打开所选的已保存版本。')}</p>
        {switchError ? <p role="alert">{t(switchError)}</p> : null}
        <div className="review-version-dialog__actions">
          <button
            type="button"
            className="button button--quiet"
            onClick={() => setTargetRevisionId('')}
          >
            {t('继续编辑')}
          </button>
          <button
            type="button"
            className="button button--outline"
            disabled={saving}
            onClick={discardAndSwitch}
          >
            {t('放弃修改并切换')}
          </button>
          <button
            type="button"
            className="button button--primary"
            disabled={saving}
            onClick={() => void saveAndSwitch()}
          >
            {saving ? t('正在保存…') : t('保存并切换')}
          </button>
        </div>
      </dialog>

      <dialog
        ref={comparisonDialog}
        className="review-version-comparison"
        aria-label={t('已保存版本对比')}
        onClose={() => setComparison(null)}
      >
        <header>
          <div>
            <h2>{t('已保存版本对比')}</h2>
            <p>
              {t('按句序号对比当前已保存 v')}
              {comparison?.current.revision?.revisionNumber ?? revisionNumber}
              {t(' 与所选已保存 v{0}。未保存修改不参与对比。', undefined, [
                comparison?.target.revision?.revisionNumber,
              ])}
            </p>
          </div>
          <button
            type="button"
            className="button button--quiet button--small"
            onClick={() => setComparison(null)}
          >
            {t('关闭')}
          </button>
        </header>
        <div className="review-version-comparison__rows">
          {comparisonRows.map((row) => (
            <article key={row.ordinal}>
              <h3>{t('第 {0} 句', undefined, [row.ordinal])}</h3>
              <div className="review-version-comparison__columns">
                <section>
                  <strong>{t('当前已保存版本')}</strong>
                  <p>{row.current || t('（此版本没有对应句子）')}</p>
                </section>
                <section>
                  <strong>{t('所选已保存版本')}</strong>
                  <InlineTextDiff before={row.current} after={row.target} />
                </section>
              </div>
            </article>
          ))}
          {comparisonRows.length === 0 ? <p>{t('两个已保存版本都没有句子。')}</p> : null}
        </div>
      </dialog>
    </>
  );
}
