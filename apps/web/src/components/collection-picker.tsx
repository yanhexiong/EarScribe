import { Layers3, Plus, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  COLLECTION_CATEGORIES,
  COLLECTION_COVER_STYLES,
  type BookshelfSummary,
  type CollectionCategory,
  type CollectionCover,
  type CollectionCoverStyle,
} from '@listening/contracts';
import { useApi } from '../api/context';
import { useCopy } from '../i18n/context';
import { CollectionCategoryLabel, CollectionCover as Cover } from './collection-cover';
import { FilePicker } from './file-picker';
import { StudioOption, StudioSelect } from './studio-select';

const styles = {
  auto: ['随名称变化', 'From title'],
  lines: ['斜线', 'Diagonal lines'],
  blocks: ['色块', 'Color blocks'],
  type: ['横线', 'Ruled lines'],
} as const;

export function CollectionEditor({
  collection,
  initialTitle = '',
  onClose,
  onSaved,
}: {
  collection?: BookshelfSummary;
  initialTitle?: string;
  onClose(): void;
  onSaved(value: BookshelfSummary): void;
}) {
  const t = useCopy();
  const api = useApi();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(collection?.title ?? initialTitle);
  const [category, setCategory] = useState<CollectionCategory>(collection?.category ?? 'custom');
  const [description, setDescription] = useState(collection?.description ?? '');
  const [mode, setMode] = useState<CollectionCover['mode']>(collection?.cover?.mode ?? 'generated');
  const [style, setStyle] = useState<CollectionCoverStyle>(
    collection?.cover?.mode === 'generated' ? collection.cover.style : 'auto',
  );
  const [image, setImage] = useState<File | null>(null);
  const [url, setUrl] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const original = collection?.cover?.mode === 'custom' ? collection.cover : undefined;
  const cover = mode === 'custom' ? original : ({ mode, style } as const);

  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    element?.showModal();
    return () => {
      if (element?.open) element.close();
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (!image) {
      setUrl(undefined);
      return;
    }
    const objectUrl = URL.createObjectURL(image);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [image]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (!title.trim() || (mode === 'custom' && !image && !original)) return;
    setError('');
    setBusy(true);
    try {
      const input = { title: title.trim(), category, description: description.trim(), cover };
      const file = mode === 'custom' ? (image ?? undefined) : undefined;
      const result = collection
        ? await api.updateShelf(
            collection.id,
            { ...input, expectedVersion: collection.version },
            file,
          )
        : await api.createShelf(input, file);
      onSaved(result.shelf);
    } catch {
      setError(
        t(
          '暂时无法保存合集，请检查封面格式或刷新后重试。',
          'Could not save the collection. Check the image format or refresh and try again.',
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <dialog
      className="collection-editor"
      ref={dialog}
      aria-labelledby={id + '-heading'}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form onSubmit={submit}>
        <header className="collection-editor__header">
          <h2 id={id + '-heading'}>
            {collection ? t('编辑合集', 'Edit collection') : t('新建合集', 'Create collection')}
          </h2>
          <button
            type="button"
            className="icon-button"
            aria-label={t('关闭', 'Close')}
            onClick={onClose}
            disabled={busy}
          >
            <X size={19} />
          </button>
        </header>
        <div className="collection-editor__body">
          <div className="collection-editor__fields">
            <label className="field-label">
              {t('合集名称', 'Collection title')}
              <input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                autoFocus
                maxLength={140}
                required
              />
            </label>
            <label className="field-label">
              {t('分类', 'Category')}
              <StudioSelect
                value={category}
                onValueChange={(value) => setCategory(value as CollectionCategory)}
              >
                {COLLECTION_CATEGORIES.map((value) => (
                  <StudioOption value={value} key={value}>
                    <span className="collection-option">
                      <CollectionCategoryLabel category={value} icon />
                    </span>
                  </StudioOption>
                ))}
              </StudioSelect>
            </label>
            <label className="field-label">
              {t('说明（可选）', 'Description (optional)')}
              <textarea
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                maxLength={1000}
                rows={2}
              />
            </label>
            <div
              className="collection-editor__mode"
              role="group"
              aria-label={t('封面来源', 'Cover source')}
            >
              <button
                className="button button--outline button--small"
                type="button"
                aria-pressed={mode === 'generated'}
                onClick={() => setMode('generated')}
              >
                {t('根据名称生成封面', 'Generate from title')}
              </button>
              <button
                className="button button--outline button--small"
                type="button"
                aria-pressed={mode === 'custom'}
                onClick={() => setMode('custom')}
              >
                {t('自定义封面', 'Custom cover')}
              </button>
            </div>
            {mode === 'generated' ? (
              <label className="field-label">
                {t('封面样式', 'Cover style')}
                <StudioSelect
                  value={style}
                  onValueChange={(value) => setStyle(value as CollectionCoverStyle)}
                >
                  {COLLECTION_COVER_STYLES.map((value) => (
                    <StudioOption key={value} value={value}>
                      {t(styles[value][0], styles[value][1])}
                    </StudioOption>
                  ))}
                </StudioSelect>
              </label>
            ) : (
              <FilePicker
                label={t('上传封面', 'Upload cover')}
                hint={t('PNG、JPEG 或 WebP，最大 5 MB。', 'PNG, JPEG, or WebP, up to 5 MB.')}
                accept=".png,.jpeg,.jpg,.webp"
                file={image}
                onChange={(file) => {
                  setError('');
                  if (file && (!file.size || file.size > 5 * 1024 * 1024)) {
                    setError(t('封面文件须小于或等于 5 MB。', 'Cover image must be at most 5 MB.'));
                    return;
                  }
                  setImage(file);
                }}
              />
            )}
          </div>
          <div className="collection-editor__preview" data-testid="collection-cover-preview">
            <Cover
              title={title}
              category={category}
              cover={cover}
              previewUrl={mode === 'custom' ? url : undefined}
            />
            <small>{t('封面预览', 'Cover preview')}</small>
          </div>
        </div>
        {error ? (
          <p className="library-inline-error" role="alert">
            {error}
          </p>
        ) : null}
        <footer className="collection-editor__footer">
          <button type="button" className="button button--quiet" disabled={busy} onClick={onClose}>
            {t('取消', 'Cancel')}
          </button>
          <button
            type="submit"
            className="button button--primary"
            disabled={busy || !title.trim() || (mode === 'custom' && !original && !image)}
          >
            {collection ? t('保存合集', 'Save collection') : t('创建合集', 'Create collection')}
          </button>
        </footer>
      </form>
    </dialog>,
    document.body,
  );
}

export function CollectionPicker({
  value,
  onChange,
}: {
  value: string | null;
  onChange(value: string | null): void;
}) {
  const api = useApi();
  const t = useCopy();
  const [collections, setCollections] = useState<BookshelfSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    let current = true;
    void api
      .listShelves()
      .then((items) => {
        if (current) {
          setCollections(items);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (current) setError(true);
      });
    return () => {
      current = false;
    };
  }, [api]);
  return (
    <div className="collection-picker">
      <label className="field-label">
        {t('归属合集', 'Collection')}
        <StudioSelect value={value ?? ''} onValueChange={(selected) => onChange(selected || null)}>
          <StudioOption value="">
            <span className="collection-option">
              <Layers3 size={16} aria-hidden="true" />
              {t('不放入合集（独立材料）', 'No collection (standalone)')}
            </span>
          </StudioOption>
          {value && !collections.some((item) => item.id === value) ? (
            <StudioOption value={value}>
              {loaded
                ? t('合集已不可用', 'Collection unavailable')
                : t('读取合集…', 'Loading collection…')}
            </StudioOption>
          ) : null}
          {collections.map((item) => (
            <StudioOption key={item.id} value={item.id}>
              <span className="collection-option">
                <Cover title={item.title} category={item.category} cover={item.cover} />
                <span>
                  <strong>{item.title}</strong>
                  <small>
                    <CollectionCategoryLabel category={item.category} />
                  </small>
                </span>
              </span>
            </StudioOption>
          ))}
        </StudioSelect>
      </label>
      <button
        className="button button--quiet button--small"
        type="button"
        onClick={() => setEditing(true)}
      >
        <Plus size={16} aria-hidden="true" />
        {t('新建合集', 'Create collection')}
      </button>
      {error ? (
        <small role="status">
          {t('暂时无法读取已有合集。', 'Existing collections could not be loaded.')}
        </small>
      ) : null}
      {editing ? (
        <CollectionEditor
          onClose={() => setEditing(false)}
          onSaved={(item) => {
            setCollections((current) => [
              ...current.filter((existing) => existing.id !== item.id),
              item,
            ]);
            onChange(item.id);
            setEditing(false);
          }}
        />
      ) : null}
    </div>
  );
}
