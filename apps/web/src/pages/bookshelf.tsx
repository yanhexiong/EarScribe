import { StudioSelect, StudioOption } from '../components/studio-select';
import { confirmAction } from '../platform/confirm';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookMarked,
  BookOpen,
  Check,
  CircleAlert,
  FileDown,
  FolderPlus,
  Layers3,
  LoaderCircle,
  Pencil,
  Play,
  Plus,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { COLLECTION_CATEGORIES, type CollectionCategory } from '@listening/contracts';
import type {
  BookshelfDetail,
  BookshelfSummary,
  LibraryMaterialOption,
  ShelfEntryView,
} from '@listening/contracts';
import { useApi } from '../api/context';
import { EmptyState, ErrorState, LoadingState } from '../components/feedback';
import { PageHeading } from '../components/page-heading';
import { usePageCrumb } from '../components/shell-outlet';
import { ShelfExportDialog, ShelfExportList } from '../components/shelf-export';
import { useCopy } from '../i18n/context';
import {
  CollectionCategoryLabel,
  CollectionCover,
  collectionCategories,
} from '../components/collection-cover';
import { CollectionEditor } from '../components/collection-picker';
import './library.css';

function ShelfCard({
  shelf,
  suggestedMaterialId,
}: {
  shelf: BookshelfSummary;
  suggestedMaterialId?: string;
}) {
  const t = useCopy();
  const ratio = shelf.unitCount
    ? Math.min(100, (shelf.completedUnitCount / shelf.unitCount) * 100)
    : 0;
  return (
    <Link
      className="library-shelf-card"
      data-testid="bookshelf-card"
      data-shelf-id={shelf.id}
      to={
        '/collections/' +
        shelf.id +
        (suggestedMaterialId ? '?material=' + encodeURIComponent(suggestedMaterialId) : '')
      }
    >
      <div className="library-shelf-cover collection-card-cover" aria-hidden="true">
        <CollectionCover title={shelf.title} category={shelf.category} cover={shelf.cover} />
      </div>
      <div className="library-shelf-card-body">
        <div className="library-shelf-card-meta">
          <span className="library-kind-label">
            <CollectionCategoryLabel category={shelf.category} icon />
          </span>
          <span>{t('{0} 篇', '{0} total', [shelf.unitCount])}</span>
        </div>
        <h2>{shelf.title}</h2>
        <p>{shelf.description || t('尚未添加说明')}</p>
        <div className="library-progress-copy">
          <span>
            {t('{0} / {1} 已完成', '{0} / {1} completed', [
              shelf.completedUnitCount,
              shelf.unitCount,
            ])}
          </span>
          <span>{t('{0} 篇可开始', '{0} ready to start', [shelf.readyUnitCount])}</span>
        </div>
        <div
          className="library-progress-track"
          aria-label={t('已完成 {0} 篇，共 {1} 篇', '{0} of {1} completed', [
            shelf.completedUnitCount,
            shelf.unitCount,
          ])}
        >
          <span style={{ width: ratio + '%' }} />
        </div>
        <div className="library-card-footer">
          {t('打开合集 ')}
          <ArrowRight size={15} />
        </div>
      </div>
    </Link>
  );
}

export function BookshelfPage() {
  const t = useCopy();
  const api = useApi();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const suggestedMaterialId = searchParams.get('suggestMaterial') || '';
  const [shelves, setShelves] = useState<BookshelfSummary[]>([]);
  const [materials, setMaterials] = useState<LibraryMaterialOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [materialsError, setMaterialsError] = useState('');
  const [materialsLoaded, setMaterialsLoaded] = useState(false);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(Boolean(suggestedMaterialId));
  const [category, setCategory] = useState<CollectionCategory | null>(null);
  const visible = category ? shelves.filter((item) => item.category === category) : shelves;

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setShelves(await api.listShelves());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '合集暂时无法加载');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!suggestedMaterialId) return;
    let active = true;
    api
      .listLibraryMaterials()
      .then((options) => {
        if (active) {
          setMaterials(options);
          setMaterialsLoaded(true);
        }
      })
      .catch((reason) => {
        if (active)
          setMaterialsError(reason instanceof Error ? reason.message : '材料信息暂时无法读取');
      });
    return () => {
      active = false;
    };
  }, [api, suggestedMaterialId]);

  const suggestedTitle = useMemo(() => {
    const option = materials.find((item) => item.materialId === suggestedMaterialId);
    return option?.materialTitle || '';
  }, [materials, suggestedMaterialId]);

  return (
    <div className="page-stack library-page">
      <PageHeading
        title={t('合集', 'Collections')}
        description={t(
          '按主题整理听力材料与听写练习。',
          'Organize listening materials and dictation practice by topic.',
        )}
        actions={
          <>
            <Link className="button button--quiet button--small" to="/import-rules">
              {t('导入规则库', 'Import Rule Library')}
            </Link>
            <button className="button button--primary" onClick={() => setShowForm(true)}>
              <Plus size={16} />
              {t('新建合集')}
            </button>
          </>
        }
      />
      {error ? <ErrorState message={t(error)} onRetry={() => void load()} /> : null}
      {loading ? <LoadingState label={t('正在读取合集')} /> : null}
      {!loading && !error && shelves.length === 0 ? (
        <div className="library-empty-layout">
          <EmptyState
            icon={BookMarked}
            title={t('合集还是空的')}
            description={t('新建一本书、一个节目或一个合集，再把已准备好的听写练习排进目录。')}
          />
        </div>
      ) : null}
      {suggestedMaterialId && materialsLoaded && !suggestedTitle && !materialsError ? (
        <div className="library-suggestion" role="status">
          {t('这份材料尚无已校对发布的版本。')}
          <Link to={'/materials/' + encodeURIComponent(suggestedMaterialId)}>
            {t('返回材料校对并发布')}
          </Link>
        </div>
      ) : null}
      {suggestedMaterialId && (suggestedTitle || materialsError) ? (
        <div className="library-suggestion" role={materialsError ? 'alert' : undefined}>
          <BookOpen size={17} />
          <span>
            {materialsError ? (
              t(materialsError)
            ) : (
              <>
                {t('创建合集后，可以把 ')}
                <strong>{suggestedTitle}</strong>
                {t(' 加入目录。')}
              </>
            )}
          </span>
          {materialsError ? (
            <button
              className="button button--quiet button--small"
              onClick={() => {
                setMaterialsError('');
                void api
                  .listLibraryMaterials()
                  .then(setMaterials)
                  .catch((reason) =>
                    setMaterialsError(
                      reason instanceof Error ? reason.message : '材料信息暂时无法读取',
                    ),
                  );
              }}
            >
              {t('重试读取')}
            </button>
          ) : null}
        </div>
      ) : null}
      {showForm ? (
        <CollectionEditor
          initialTitle={suggestedTitle}
          onClose={() => setShowForm(false)}
          onSaved={(shelf) => {
            setShowForm(false);
            navigate(
              '/collections/' +
                shelf.id +
                (suggestedMaterialId ? '?material=' + encodeURIComponent(suggestedMaterialId) : ''),
            );
          }}
        />
      ) : null}
      {!loading && !error && shelves.length > 0 ? (
        <>
          <div
            className="collection-filter"
            role="group"
            aria-label={t('合集分类', 'Collection categories')}
          >
            <button
              type="button"
              className="button button--outline button--small"
              aria-pressed={!category}
              onClick={() => setCategory(null)}
            >
              {t('全部', 'All')}
            </button>
            {COLLECTION_CATEGORIES.map((value) => (
              <button
                type="button"
                className="button button--outline button--small"
                key={value}
                aria-pressed={value === category}
                onClick={() => setCategory(value)}
              >
                <CollectionCategoryLabel category={value} icon />
              </button>
            ))}
          </div>
          <div className="library-shelf-grid">
            {visible.map((shelf) => (
              <ShelfCard key={shelf.id} shelf={shelf} suggestedMaterialId={suggestedMaterialId} />
            ))}
          </div>
          {!visible.length ? (
            <EmptyState
              icon={BookMarked}
              title={t('这个分类还没有合集', 'No collections in this category')}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}

type AddMode = 'section' | 'unit';

function collectDescendantIds(entries: ShelfEntryView[], rootId: string) {
  const collected = new Set<string>([rootId]);
  const addChildren = (parentId: string) => {
    for (const child of entries.filter((entry) => entry.parentId === parentId)) {
      if (!collected.has(child.id)) {
        collected.add(child.id);
        addChildren(child.id);
      }
    }
  };
  addChildren(rootId);
  return collected;
}

function hasUnits(entries: ShelfEntryView[], sectionId: string) {
  const ids = collectDescendantIds(entries, sectionId);
  return entries.some((entry) => entry.kind === 'unit' && ids.has(entry.id));
}

function groupEntries(entries: ShelfEntryView[]) {
  const groups = new Map<string | null, ShelfEntryView[]>();
  for (const entry of entries) {
    const key = entry.parentId;
    groups.set(key, [...(groups.get(key) || []), entry]);
  }
  for (const group of groups.values()) group.sort((left, right) => left.position - right.position);
  return groups;
}

function entryStatus(entry: ShelfEntryView) {
  if (entry.kind === 'section') return null;
  if (entry.availability === 'pending_publication') return { label: '待校对发布', tone: 'warning' };
  if (entry.completed) return { label: '已完成', tone: 'complete' };
  if (entry.availability === 'needs_exercise') return { label: '缺少练习', tone: 'warning' };
  if (entry.availability === 'unavailable') return { label: '暂不可用', tone: 'muted' };
  if (entry.activeSessionId) return { label: '继续学习', tone: 'active' };
  return { label: '可开始', tone: 'ready' };
}

export function BookDetailPage() {
  const api = useApi();
  const t = useCopy();
  const navigate = useNavigate();
  const { shelfId = '' } = useParams();
  const [searchParams] = useSearchParams();
  const suggestedMaterialId = searchParams.get('material') || '';
  const [detail, setDetail] = useState<BookshelfDetail | null>(null);
  usePageCrumb(detail?.shelf.id === shelfId ? detail.shelf.title : undefined);
  const [materials, setMaterials] = useState<LibraryMaterialOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [materialsLoading, setMaterialsLoading] = useState(true);
  const [error, setError] = useState('');
  const [materialsError, setMaterialsError] = useState('');
  const [busyKey, setBusyKey] = useState('');
  const [showShelfEditor, setShowShelfEditor] = useState(false);
  const [addMode, setAddMode] = useState<AddMode | null>(suggestedMaterialId ? 'unit' : null);
  const [entryTitle, setEntryTitle] = useState('');
  const [newParentId, setNewParentId] = useState('');
  const [selectedRevisionId, setSelectedRevisionId] = useState('');
  const [selectedExerciseId, setSelectedExerciseId] = useState('');
  const [editingEntryId, setEditingEntryId] = useState('');
  const [entryDraft, setEntryDraft] = useState({ title: '', parentId: '', exerciseVersionId: '' });
  const [notice, setNotice] = useState('');
  /** undefined: dialog closed; null: whole shelf; id: one section. */
  const [exportRoot, setExportRoot] = useState<string | null | undefined>(undefined);
  const [exportRefresh, setExportRefresh] = useState(0);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const next = await api.getShelf(shelfId);
      setDetail(next);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '合集详情暂时无法加载');
    } finally {
      setLoading(false);
    }
  }, [api, shelfId]);

  const loadMaterials = useCallback(async () => {
    setMaterialsLoading(true);
    setMaterialsError('');
    try {
      const options = await api.listLibraryMaterials();
      setMaterials(options);
    } catch (reason) {
      setMaterialsError(reason instanceof Error ? reason.message : '可加入的材料暂时无法读取');
    } finally {
      setMaterialsLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);
  useEffect(() => {
    void loadMaterials();
  }, [loadMaterials]);

  const groups = useMemo(() => groupEntries(detail?.entries || []), [detail?.entries]);
  const selectedOption = materials.find((option) => option.revisionId === selectedRevisionId);
  const sectionOptions = (detail?.entries || []).filter((entry) => entry.kind === 'section');

  useEffect(() => {
    if (!suggestedMaterialId || materialsLoading || selectedRevisionId) return;
    const eligible = materials
      .filter((option) => option.materialId === suggestedMaterialId)
      .sort((left, right) => right.revisionNumber - left.revisionNumber);
    if (eligible[0]) {
      setSelectedRevisionId(eligible[0].revisionId);
      setSelectedExerciseId('');
      setEntryTitle(eligible[0].materialTitle);
      setAddMode('unit');
      setNotice(
        eligible[0].exercises.length
          ? '已选中该材料的最新可用版本，请选择听写练习后加入目录。'
          : '已选中该材料的最新可用版本，但还没有可用的听写练习。',
      );
    } else if (!materialsError) {
      setNotice('这份材料还没有可加入的已发布版本。');
    }
  }, [materials, materialsError, materialsLoading, selectedRevisionId, suggestedMaterialId]);

  async function deleteShelf() {
    if (
      !detail ||
      !(await confirmAction(
        t('删除「{0}」？其中的目录也会一并移除。', undefined, [detail.shelf.title]),
      ))
    )
      return;
    setBusyKey('shelf-delete');
    setError('');
    try {
      await api.removeShelf(shelfId, detail.shelf.version);
      navigate('/collections');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '合集删除失败');
      setBusyKey('');
    }
  }

  async function addEntry(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail || !addMode) return;
    const title = entryTitle.trim() || (addMode === 'unit' ? selectedOption?.materialTitle : '');
    if (!title) {
      setError(addMode === 'unit' ? '请填写单元名称并选择材料版本。' : '请填写目录名称。');
      return;
    }
    if (addMode === 'unit' && !selectedOption) {
      setError('请选择一份已发布的材料版本。');
      return;
    }
    setError('');
    setBusyKey('add');
    try {
      const next = await api.addShelfEntry(shelfId, {
        expectedVersion: detail.shelf.version,
        parentId: newParentId || null,
        title,
        kind: addMode,
        ...(addMode === 'unit' && selectedOption
          ? { materialRevisionId: selectedOption.revisionId }
          : {}),
        ...(addMode === 'unit' && selectedExerciseId
          ? { exerciseVersionId: selectedExerciseId }
          : {}),
      });
      setDetail(next);
      setEntryTitle('');
      setNewParentId('');
      setSelectedRevisionId('');
      setSelectedExerciseId('');
      setAddMode(null);
      setNotice(
        addMode === 'unit' && !selectedExerciseId
          ? '单元已加入目录；请先在材料库准备听写练习后再开始。'
          : '已加入目录。',
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '目录更新失败');
    } finally {
      setBusyKey('');
    }
  }

  async function updateEntry(
    entry: ShelfEntryView,
    patch: {
      title?: string;
      parentId?: string | null;
      position?: number;
      exerciseVersionId?: string | null;
    },
    key: string,
  ) {
    if (!detail) return;
    setError('');
    setBusyKey(key);
    try {
      const next = await api.updateShelfEntry(shelfId, entry.id, {
        expectedVersion: detail.shelf.version,
        ...patch,
      });
      setDetail(next);
      setEditingEntryId('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '目录更新失败');
    } finally {
      setBusyKey('');
    }
  }

  async function removeEntry(entry: ShelfEntryView) {
    if (!detail || !(await confirmAction(t('移除「{0}」？', undefined, [entry.title])))) return;
    setBusyKey('remove-' + entry.id);
    setError('');
    try {
      setDetail(await api.removeShelfEntry(shelfId, entry.id, detail.shelf.version));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '目录节点无法移除');
    } finally {
      setBusyKey('');
    }
  }

  async function startEntry(entry: ShelfEntryView) {
    if (!detail || entry.kind !== 'unit' || entry.availability !== 'ready') return;
    setBusyKey('start-' + entry.id);
    setError('');
    try {
      const session = await api.startShelfEntry(
        shelfId,
        entry.id,
        entry.exerciseVersionId ?? undefined,
      );
      navigate('/sessions/' + session.session.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '练习暂时无法开始');
    } finally {
      setBusyKey('');
    }
  }

  function renderEntries(parentId: string | null, depth: number): React.ReactNode {
    return (groups.get(parentId) || []).map((entry, index, siblings) => {
      const status = entryStatus(entry);
      const possibleParents = sectionOptions.filter(
        (section) => !collectDescendantIds(detail?.entries || [], entry.id).has(section.id),
      );
      const availableExercises = entry.materialRevisionId
        ? materials.find((option) => option.revisionId === entry.materialRevisionId)?.exercises ||
          []
        : [];
      return (
        <div className="library-entry-wrap" key={entry.id}>
          <article
            className={'library-entry library-entry--' + entry.kind}
            data-testid="shelf-entry"
            data-entry-id={entry.id}
            style={{ '--entry-depth': Math.min(depth, 5) } as React.CSSProperties}
          >
            <span className="library-entry-icon" aria-hidden="true">
              {entry.kind === 'section' ? <FolderPlus size={18} /> : <BookOpen size={18} />}
            </span>
            {editingEntryId === entry.id ? (
              <form
                className="library-entry-edit"
                onSubmit={(event) => {
                  event.preventDefault();
                  void updateEntry(
                    entry,
                    {
                      title: entryDraft.title.trim(),
                      parentId: entryDraft.parentId || null,
                      ...(entry.kind === 'unit'
                        ? { exerciseVersionId: entryDraft.exerciseVersionId || null }
                        : {}),
                    },
                    'entry-' + entry.id,
                  );
                }}
              >
                <label className="field-label">
                  {t('名称')}
                  <input
                    value={entryDraft.title}
                    onChange={(event) =>
                      setEntryDraft((value) => ({ ...value, title: event.target.value }))
                    }
                    required
                  />
                </label>
                <label className="field-label">
                  {t('所在目录')}
                  <StudioSelect
                    value={entryDraft.parentId}
                    onValueChange={(selectedValue) =>
                      setEntryDraft((value) => ({ ...value, parentId: selectedValue }))
                    }
                  >
                    <StudioOption value="">{t('合集根目录')}</StudioOption>
                    {possibleParents.map((section) => (
                      <StudioOption value={section.id} key={section.id}>
                        {section.title}
                      </StudioOption>
                    ))}
                  </StudioSelect>
                </label>
                {entry.kind === 'unit' ? (
                  <label className="field-label">
                    {t('听写练习')}
                    <StudioSelect
                      value={entryDraft.exerciseVersionId}
                      onValueChange={(selectedValue) =>
                        setEntryDraft((value) => ({
                          ...value,
                          exerciseVersionId: selectedValue,
                        }))
                      }
                    >
                      <StudioOption value="">{t('未选择')}</StudioOption>
                      {availableExercises.map((exercise) => (
                        <StudioOption key={exercise.id} value={exercise.id}>
                          {exercise.title}
                        </StudioOption>
                      ))}
                    </StudioSelect>
                  </label>
                ) : null}
                <div className="library-entry-edit-actions">
                  <button
                    className="button button--primary button--small"
                    type="submit"
                    disabled={busyKey === 'entry-' + entry.id}
                  >
                    <Save size={14} />
                    {t('保存')}
                  </button>
                  <button
                    className="button button--quiet button--small"
                    type="button"
                    onClick={() => setEditingEntryId('')}
                  >
                    {t('取消')}
                  </button>
                </div>
              </form>
            ) : (
              <>
                <div className="library-entry-main">
                  <div className="library-entry-titleline">
                    <strong>{entry.title}</strong>
                    {status ? (
                      <span className={'library-entry-status library-entry-status--' + status.tone}>
                        {t(status.label)}
                      </span>
                    ) : null}
                  </div>
                  <div className="library-entry-meta">
                    {entry.kind === 'section' ? (
                      <span>
                        {t('目录 · ')}
                        {groups.get(entry.id)?.length || 0}
                        {t(' 项')}
                      </span>
                    ) : (
                      <>
                        <span>
                          {entry.availability === 'ready'
                            ? t('听写练习已就绪')
                            : entry.availability === 'pending_publication'
                              ? t('待校对发布', 'Awaiting review and publication')
                              : entry.availability === 'needs_exercise'
                                ? t('需要添加听写练习')
                                : t('材料当前不可用')}
                        </span>
                        {entry.estimatedMinutes > 0 ? (
                          <span>{t('约 {0} 分钟', undefined, [entry.estimatedMinutes])}</span>
                        ) : null}
                      </>
                    )}
                  </div>
                </div>
                <div className="library-entry-actions">
                  {entry.kind === 'unit' && entry.availability === 'ready' ? (
                    <button
                      className="button button--outline button--small"
                      onClick={() => void startEntry(entry)}
                      disabled={busyKey === 'start-' + entry.id}
                    >
                      <Play size={14} />
                      {busyKey === 'start-' + entry.id
                        ? t('正在打开…')
                        : entry.activeSessionId
                          ? t('继续练习')
                          : entry.completed
                            ? t('再练一次')
                            : t('开始练习')}
                    </button>
                  ) : null}
                  {entry.availability === 'pending_publication' && entry.materialId ? (
                    <Link
                      to={'/materials/' + encodeURIComponent(entry.materialId)}
                      className="button button--quiet button--small"
                    >
                      {t('校对原文', 'Review transcript')}
                    </Link>
                  ) : null}
                  {entry.kind === 'section' ? (
                    <button
                      className="icon-button"
                      data-tooltip={t('导出本目录的听写讲义')}
                      aria-label={t('导出 {0}', undefined, [entry.title])}
                      disabled={!hasUnits(detail?.entries ?? [], entry.id)}
                      onClick={() => setExportRoot(entry.id)}
                    >
                      <FileDown size={15} />
                    </button>
                  ) : null}
                  <button
                    className="icon-button"
                    data-tooltip={t('上移')}
                    aria-label={t('上移 {0}', undefined, [entry.title])}
                    disabled={index === 0 || Boolean(busyKey)}
                    onClick={() =>
                      void updateEntry(
                        entry,
                        { position: siblings[index - 1]?.position },
                        'move-' + entry.id,
                      )
                    }
                  >
                    <ArrowUp size={15} />
                  </button>
                  <button
                    className="icon-button"
                    data-tooltip={t('下移')}
                    aria-label={t('下移 {0}', undefined, [entry.title])}
                    disabled={index === siblings.length - 1 || Boolean(busyKey)}
                    onClick={() =>
                      void updateEntry(
                        entry,
                        { position: siblings[index + 1]?.position },
                        'move-' + entry.id,
                      )
                    }
                  >
                    <ArrowDown size={15} />
                  </button>
                  <button
                    className="icon-button"
                    data-tooltip={t('编辑目录节点')}
                    aria-label={t('编辑 {0}', undefined, [entry.title])}
                    disabled={Boolean(busyKey)}
                    onClick={() => {
                      setEntryDraft({
                        title: entry.title,
                        parentId: entry.parentId || '',
                        exerciseVersionId: entry.exerciseVersionId || '',
                      });
                      setEditingEntryId(entry.id);
                    }}
                  >
                    <Pencil size={15} />
                  </button>
                  <button
                    className="icon-button library-remove-button"
                    data-tooltip={t('移除')}
                    aria-label={t('移除 {0}', undefined, [entry.title])}
                    disabled={Boolean(busyKey)}
                    onClick={() => void removeEntry(entry)}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </>
            )}
          </article>
          {entry.kind === 'section' ? (
            <div className="library-entry-children">{renderEntries(entry.id, depth + 1)}</div>
          ) : null}
        </div>
      );
    });
  }

  return (
    <div className="page-stack library-page library-detail-page">
      <Link className="back-link back-link--mobile" to="/collections">
        <ArrowLeft size={15} />
        {t('返回合集')}
      </Link>
      {error ? <ErrorState message={t(error)} onRetry={() => void loadDetail()} /> : null}
      {loading ? <LoadingState label={t('正在读取合集详情')} /> : null}
      {!loading && !error && detail ? (
        <>
          <div className="collection-detail-heading">
            <div className="collection-header-cover">
              <CollectionCover
                title={detail.shelf.title}
                category={detail.shelf.category}
                cover={detail.shelf.cover}
              />
            </div>
            <PageHeading
              eyebrow={t(
                collectionCategories[detail.shelf.category].zh,
                collectionCategories[detail.shelf.category].en,
              )}
              title={detail.shelf.title}
              description={detail.shelf.description || t('整理目录中的材料与听写练习。')}
              actions={
                <>
                  <button
                    className="button button--outline"
                    onClick={() => setExportRoot(null)}
                    disabled={!detail.shelf.unitCount}
                    data-tooltip={detail.shelf.unitCount ? undefined : t('合集里还没有单元')}
                  >
                    <FileDown size={15} />
                    {t('导出讲义')}
                  </button>
                  <button
                    className="button button--outline"
                    onClick={() => setShowShelfEditor((value) => !value)}
                  >
                    <Pencil size={15} />
                    {t('编辑合集')}
                  </button>
                  <button
                    className="button button--quiet library-danger-action"
                    onClick={() => void deleteShelf()}
                    disabled={Boolean(busyKey)}
                  >
                    <Trash2 size={15} />
                    {t('删除')}
                  </button>
                </>
              }
            />
          </div>
          {notice ? (
            <div className="library-notice" role="status">
              <Check size={16} />
              {t(notice)}
              <button
                className="icon-button"
                aria-label={t('关闭提示')}
                onClick={() => setNotice('')}
              >
                <X size={15} />
              </button>
            </div>
          ) : null}
          {exportRoot !== undefined ? (
            <ShelfExportDialog
              shelf={detail.shelf}
              entries={detail.entries}
              rootId={exportRoot}
              onClose={() => setExportRoot(undefined)}
              onCreated={() => {
                setExportRoot(undefined);
                setExportRefresh((value) => value + 1);
                setNotice('已开始导出，完成后可在“导出记录”中下载。');
              }}
            />
          ) : null}
          {showShelfEditor ? (
            <CollectionEditor
              collection={detail.shelf}
              onClose={() => setShowShelfEditor(false)}
              onSaved={(shelf) => {
                setDetail((current) => (current ? { ...current, shelf } : current));
                setShowShelfEditor(false);
                setNotice('合集信息已保存。');
              }}
            />
          ) : null}
          <div className="library-detail-summary">
            <div>
              <span className="library-summary-icon">
                <BookOpen size={21} aria-hidden="true" />
              </span>
              <span>
                <strong>
                  {detail.shelf.completedUnitCount} / {detail.shelf.unitCount}
                </strong>
                <small>{t('篇练习已完成')}</small>
              </span>
            </div>
            <div>
              <span className="library-summary-icon library-summary-icon--gold">
                <Check size={20} />
              </span>
              <span>
                <strong>{detail.shelf.readyUnitCount}</strong>
                <small>{t('篇可以开始')}</small>
              </span>
            </div>
            <div>
              <span className="library-summary-icon library-summary-icon--coral">
                <Layers3 size={20} />
              </span>
              <span>
                <strong>{detail.entries.filter((entry) => entry.kind === 'section').length}</strong>
                <small>{t('个目录')}</small>
              </span>
            </div>
          </div>

          <section className="library-directory-section">
            <div className="section-heading library-section-heading">
              <div>
                <h2>
                  {t('目录')}{' '}
                  <span className="library-count">
                    {t('{0} 篇', '{0} total', [detail.shelf.unitCount])}
                  </span>
                </h2>
              </div>
              <div className="library-add-actions">
                <button
                  className="button button--outline button--small"
                  onClick={() => {
                    setAddMode(addMode === 'section' ? null : 'section');
                    setError('');
                  }}
                >
                  <FolderPlus size={15} />
                  {t('新建目录')}
                </button>
                <button
                  className="button button--primary button--small"
                  onClick={() => {
                    setAddMode(addMode === 'unit' ? null : 'unit');
                    setError('');
                  }}
                >
                  <Plus size={15} />
                  {t('加入材料')}
                </button>
              </div>
            </div>
            {materialsLoading ? (
              <div className="library-material-load" role="status">
                <LoaderCircle className="spin" size={15} />
                {t('正在读取可加入的材料版本')}
              </div>
            ) : null}
            {materialsError && !materialsLoading ? (
              <ErrorState message={t(materialsError)} onRetry={() => void loadMaterials()} />
            ) : null}
            {addMode ? (
              <form
                className="library-add-form"
                data-testid="shelf-entry-form"
                data-mode={addMode}
                onSubmit={(event) => void addEntry(event)}
              >
                <div className="library-add-form-head">
                  <h3>{addMode === 'section' ? t('新建目录') : t('加入一个听写单元')}</h3>
                  <button
                    className="icon-button"
                    type="button"
                    aria-label={t('关闭表单')}
                    onClick={() => setAddMode(null)}
                  >
                    <X size={17} />
                  </button>
                </div>
                <div className="library-add-form-grid">
                  {addMode === 'unit' ? (
                    <>
                      <label className="field-label">
                        {t('材料版本')}
                        <StudioSelect
                          value={selectedRevisionId}
                          onValueChange={(selectedValue) => {
                            const next = materials.find(
                              (option) => option.revisionId === selectedValue,
                            );
                            setSelectedRevisionId(selectedValue);
                            setSelectedExerciseId('');
                            if (next) setEntryTitle(next.materialTitle);
                          }}
                          disabled={materialsLoading || Boolean(materialsError)}
                        >
                          <StudioOption value="">{t('选择已发布版本')}</StudioOption>
                          {materials.map((option) => (
                            <StudioOption key={option.revisionId} value={option.revisionId}>
                              {t('{0} · 第 {1} 版', undefined, [
                                option.materialTitle,
                                option.revisionNumber,
                              ])}
                            </StudioOption>
                          ))}
                        </StudioSelect>
                      </label>
                      <label className="field-label">
                        {t('听写练习')}
                        <StudioSelect
                          value={selectedExerciseId}
                          onValueChange={(selectedValue) => setSelectedExerciseId(selectedValue)}
                          disabled={!selectedOption?.exercises.length}
                        >
                          <StudioOption value="">
                            {selectedOption
                              ? selectedOption.exercises.length
                                ? t('暂不选择')
                                : t('该版本没有可用练习')
                              : t('先选择材料版本')}
                          </StudioOption>
                          {selectedOption?.exercises.map((exercise) => (
                            <StudioOption key={exercise.id} value={exercise.id}>
                              {exercise.title}
                            </StudioOption>
                          ))}
                        </StudioSelect>
                      </label>
                    </>
                  ) : null}
                  <label className="field-label">
                    {addMode === 'section' ? t('目录名称') : t('单元名称')}
                    <input
                      value={entryTitle}
                      onChange={(event) => setEntryTitle(event.target.value)}
                      placeholder={
                        addMode === 'section' ? t('例如：第一章') : t('默认使用材料标题')
                      }
                      required={addMode === 'section'}
                      maxLength={140}
                    />
                  </label>
                  <label className="field-label">
                    {t('放入目录')}
                    <StudioSelect
                      value={newParentId}
                      onValueChange={(selectedValue) => setNewParentId(selectedValue)}
                    >
                      <StudioOption value="">{t('合集根目录')}</StudioOption>
                      {sectionOptions.map((section) => (
                        <StudioOption value={section.id} key={section.id}>
                          {section.title}
                        </StudioOption>
                      ))}
                    </StudioSelect>
                  </label>
                </div>
                {addMode === 'unit' && selectedOption && !selectedOption.exercises.length ? (
                  <div className="library-missing-exercise">
                    <CircleAlert size={16} />
                    <span>
                      {t(
                        '这份材料还没有已发布的听写练习。可以先加入目录，准备好练习后再编辑此单元；开始按钮会保持不可用。',
                      )}
                    </span>
                  </div>
                ) : null}
                <div className="library-form-actions">
                  <button
                    className="button button--quiet"
                    type="button"
                    onClick={() => setAddMode(null)}
                  >
                    {t('取消')}
                  </button>
                  <button
                    className="button button--primary"
                    type="submit"
                    disabled={
                      busyKey === 'add' ||
                      (addMode === 'unit' && (!selectedOption || materialsLoading))
                    }
                  >
                    {busyKey === 'add' ? (
                      <LoaderCircle className="spin" size={15} />
                    ) : (
                      <Plus size={15} />
                    )}
                    {addMode === 'section' ? t('创建目录') : t('加入目录')}
                  </button>
                </div>
              </form>
            ) : null}
            {detail.entries.length ? (
              <div className="library-directory" data-testid="shelf-directory">
                {renderEntries(null, 0)}
              </div>
            ) : (
              <EmptyState
                icon={FolderPlus}
                title={t('目录还没有内容')}
                description={t('先新建目录，或加入一份已有的材料版本。')}
              />
            )}
          </section>
          <ShelfExportList shelfId={detail.shelf.id} refreshToken={exportRefresh} />
        </>
      ) : null}
    </div>
  );
}
