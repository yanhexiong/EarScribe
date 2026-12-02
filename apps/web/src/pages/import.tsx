import {
  ArrowLeft,
  ClipboardList,
  FileAudio2,
  FileText,
  Film,
  Upload,
  X,
  ListPlus,
  ScanText,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  localImportPolicy,
  validateLocalFile,
  type LocalFileKind,
  type LocalTextFormat,
  type ImportRuleOptions,
} from '@listening/contracts';
import { useApi } from '../api/context';
import { ErrorState, LoadingState } from '../components/feedback';
import { PageHeading } from '../components/page-heading';
import { MaterialAcquisitionNav } from '../components/material-acquisition-nav';
import { CapabilityGate, useImportCapabilities } from '../components/capability-gate';
import { CollectionPicker } from '../components/collection-picker';
import { ExamPackImport } from '../components/exam-pack-import';
import { ImportRuleSelector } from '../features/import-rules';
import { StudioSummary } from '../components/studio-summary';
import { useCopy } from '../i18n/context';
import './import-tasks.css';

type TextSource = 'paste' | 'subtitle' | 'document';
const chooseFileCopy: Record<LocalFileKind, string> = {
  audio: 'Choose or drop an audio file',
  video: 'Choose or drop a video file',
  subtitle: 'Choose or drop a subtitle file',
  document: 'Choose or drop a text document',
};

function FilePicker({
  kind,
  file,
  savedName,
  disabled = false,
  onBlocked,
  onChoose,
  onRemove,
  onError,
}: {
  kind: LocalFileKind;
  file?: File;
  savedName?: string;
  disabled?: boolean;
  onBlocked?: () => void;
  onChoose: (file: File) => void;
  onRemove: () => void;
  onError: (message: string) => void;
}) {
  const t = useCopy();
  const ref = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const policy = localImportPolicy[kind];
  const fileType = t(policy.label);
  const select = (next?: File) => {
    if (!next || disabled) return;
    const error = validateLocalFile(kind, next.name, next.size);
    if (error) {
      onError(error);
      return;
    }
    onError('');
    onChoose(next);
  };
  return (
    <div
      className={'local-file-picker' + (dragging ? ' is-dragging' : '')}
      onDragOver={(event) => {
        event.preventDefault();
        if (disabled) return;
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        if (event.dataTransfer.files.length > 1) onError('每个区域一次选择一个文件。');
        else select(event.dataTransfer.files[0]);
      }}
    >
      <input
        ref={ref}
        className="visually-hidden"
        type="file"
        tabIndex={-1}
        disabled={disabled}
        accept={policy.extensions.map((value) => '.' + value).join(',')}
        aria-label={t('选择{0}文件', 'Choose {0} file', [fileType])}
        onChange={(event) => {
          select(event.target.files?.[0]);
          event.target.value = '';
        }}
      />
      <button
        type="button"
        className="local-file-picker__choose"
        aria-disabled={disabled || undefined}
        onClick={() => (disabled ? onBlocked?.() : ref.current?.click())}
      >
        {kind === 'video' ? (
          <Film size={24} />
        ) : kind === 'audio' ? (
          <FileAudio2 size={24} />
        ) : (
          <FileText size={24} />
        )}
        <span>
          <strong>
            {file?.name || savedName || t('选择或拖入{0}文件', chooseFileCopy[kind], [fileType])}
          </strong>
          <small>
            {file
              ? t('{0} MB · 将上传替换', undefined, [(file.size / 1024 / 1024).toFixed(1)])
              : savedName
                ? t('保留任务中已上传的文件')
                : t('支持 {0}', undefined, [
                    policy.extensions.map((value) => value.toUpperCase()).join(' / '),
                  ])}
          </small>
        </span>
        <Upload size={18} />
      </button>
      {file || savedName ? (
        <button
          type="button"
          className="button button--quiet"
          aria-label={t('移除{0}文件', 'Remove {0} file', [fileType])}
          onClick={onRemove}
        >
          <X size={16} />
          {t('移除')}
        </button>
      ) : null}
      <p>
        {t('最大 {0} MB。', 'Up to {0} MB. ', [policy.maxBytes / 1024 / 1024])}
        {kind === 'video'
          ? t('解析时会提取音轨，生成可播放音频。')
          : kind === 'subtitle'
            ? t('保留字幕自带的时间；导入后仍可试听校对。')
            : kind === 'document'
              ? t('PDF 需包含文字层；扫描件或图片请使用文档 OCR。')
              : t('可以单独导入，随后转写或补充原文。')}
      </p>
    </div>
  );
}
export function ImportPage() {
  const api = useApi();
  const t = useCopy();
  const { capabilities, refresh } = useImportCapabilities();
  const mediaCapability = capabilities?.find((view) => view.id === 'local-media');
  const subtitleCapability = capabilities?.find((view) => view.id === 'subtitle-ocr');
  const mediaAvailable = mediaCapability ? mediaCapability.status === 'ready' : undefined;
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const taskId = search.get('task') || undefined;
  const pack = search.get('pack');
  const [title, setTitle] = useState('');
  const [collectionId, setCollectionId] = useState<string | null>(null);
  const [importRuleId, setImportRuleId] = useState<string | null>(null);
  const [importOverrides, setImportOverrides] = useState<ImportRuleOptions>({});
  const [mediaGate, showMediaGate] = useState(false);
  const [ocrGate, setOcrGate] = useState(false);
  const [mediaKind, setMediaKind] = useState<'audio' | 'video'>('audio');
  const [media, setMedia] = useState<File>();
  const [mediaName, setMediaName] = useState('');
  const [textSource, setTextSource] = useState<TextSource>('paste');
  const [document, setDocument] = useState<File>();
  const [documentName, setDocumentName] = useState('');
  const [text, setText] = useState('');
  const [format, setFormat] = useState<LocalTextFormat>('auto');
  const [autoStart, setAutoStart] = useState(true);
  const [version, setVersion] = useState<number>();
  const [removeMedia, setRemoveMedia] = useState(false);
  const [removeDocument, setRemoveDocument] = useState(false);
  const [loading, setLoading] = useState(!!taskId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!taskId) return;
    let ignore = false;
    setLoading(true);
    void api
      .getJob(taskId)
      .then((job) => {
        if (ignore) return;
        if (job.type !== 'local_import') throw new Error('这不是本地解析任务');
        if (['running', 'queued'].includes(job.status))
          throw new Error('请先在处理任务中停止该任务，再修改参数或更换文件。');
        const input = job.input || {};
        setTitle(String(input.title || ''));
        setCollectionId(typeof input.collectionId === 'string' ? input.collectionId : null);
        setImportRuleId(typeof input.importRuleId === 'string' ? input.importRuleId : null);
        setImportOverrides(
          (input.importOptions as ImportRuleOptions | undefined) ?? {
            language: { sourceLanguage: String(input.language || 'en') },
          },
        );
        setMediaKind(input.mediaKind === 'video' ? 'video' : 'audio');
        setMediaName(String(input.mediaName || ''));
        setDocumentName(String(input.documentName || ''));
        setText(String(input.text || ''));
        setFormat((input.format || 'auto') as LocalTextFormat);
        setVersion(job.inputVersion || 1);
        setTextSource(
          input.documentName
            ? /\.(srt|vtt|ass|ssa)$/i.test(String(input.documentName))
              ? 'subtitle'
              : 'document'
            : 'paste',
        );
      })
      .catch((reason) => {
        if (!ignore) setError(reason instanceof Error ? reason.message : '任务读取失败');
      })
      .finally(() => {
        if (!ignore) setLoading(false);
      });
    return () => {
      ignore = true;
    };
  }, [taskId, api]);
  const chooseTextSource = (next: TextSource) => {
    setTextSource(next);
    setFormat('auto');
    setDocument(undefined);
    if (next === 'paste') {
      setDocumentName('');
      setRemoveDocument(true);
    } else if (
      documentName &&
      (next === 'subtitle') !== /\.(srt|vtt|ass|ssa)$/i.test(documentName)
    ) {
      setDocumentName('');
      setRemoveDocument(true);
    }
  };
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    const hasText = textSource === 'paste' ? !!text.trim() : !!(document || documentName);
    if (mediaAvailable === false && (media || mediaName)) {
      showMediaGate(true);
      return;
    }
    if (
      (importRuleId === 'local-video-ocr' || importOverrides.parsingOptions?.enableOcr) &&
      subtitleCapability?.status !== 'ready'
    ) {
      setOcrGate(true);
      return;
    }
    if (!media && !mediaName && !hasText) {
      setError('请至少添加音频、视频、字幕、文字文档或粘贴原文。');
      return;
    }
    setBusy(true);
    try {
      const result = await api.createLocalImportTask({
        title: title.trim(),
        collectionId,
        importRuleId,
        importOverrides,
        format,
        media,
        mediaKind,
        document: textSource === 'paste' ? undefined : document,
        text: textSource === 'paste' ? text : '',
        autoStart,
        taskId,
        expectedVersion: version,
        removeMedia,
        removeDocument: textSource === 'paste' || removeDocument,
      });
      navigate('/jobs?task=' + result.jobId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '创建解析任务失败');
    } finally {
      setBusy(false);
    }
  }
  if (loading) return <LoadingState label={t('正在读取解析任务')} />;

  if (!taskId && (pack === 'cambridge' || pack === 'toefl')) {
    return (
      <div className="page-stack">
        <PageHeading
          title={
            pack === 'cambridge'
              ? t('剑桥雅思听力系列', 'Cambridge IELTS Listening')
              : t('托福 TPO 听力', 'TOEFL TPO Listening')
          }
        />
        <MaterialAcquisitionNav active="local" />
        <div className="import-main">
          <ExamPackImport
            collectionId={collectionId}
            onCollectionChange={setCollectionId}
            mediaCapability={mediaCapability}
            onRefresh={refresh}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="page-stack">
      <Link
        className={taskId ? 'back-link' : 'back-link back-link--mobile'}
        to={taskId ? '/jobs' : '/materials'}
      >
        <ArrowLeft size={15} />
        {taskId ? t('返回处理任务') : t('返回材料库')}
      </Link>
      <PageHeading
        title={taskId ? t('修改解析任务') : t('添加材料', 'Add material')}
        description={
          taskId
            ? t(
                '修改媒体、正文或解析参数后，保存或重新开始任务。',
                'Update the media, transcript, or parsing options, then save or restart the task.',
              )
            : undefined
        }
      />
      {!taskId ? <MaterialAcquisitionNav active="local" /> : null}
      {error ? <ErrorState message={t(error)} /> : null}
      <form className="import-layout" onSubmit={(event) => void submit(event)}>
        <section className="import-main local-import-main">
          <label className="field-label">
            {t('材料标题')}
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t('例如：The Little Prince · Chapter 1')}
              maxLength={300}
              required
            />
          </label>
          <ImportRuleSelector
            channel="local"
            value={importRuleId}
            fileName={media?.name || mediaName || document?.name || documentName || undefined}
            onValueChange={setImportRuleId}
            overrides={importOverrides}
            onOverridesChange={setImportOverrides}
          />
          <CollectionPicker value={collectionId} onChange={setCollectionId} />
          <div className="local-import-inputs">
            <section className="local-import-input" aria-labelledby="import-media-title">
              <div className="local-import-header">
                <h2 id="import-media-title">{t('音频或视频', 'Audio or video')}</h2>
                <span>{t('可选', 'Optional')}</span>
              </div>
              <div className="local-import-tabs" role="group" aria-label={t('媒体文件类型')}>
                {(['audio', 'video'] as const).map((kind) => (
                  <button
                    className="button button--quiet button--small"
                    key={kind}
                    type="button"
                    aria-pressed={mediaKind === kind}
                    aria-disabled={mediaAvailable === false || undefined}
                    onClick={() => {
                      if (mediaAvailable === false) showMediaGate(true);
                      if (kind !== mediaKind) {
                        setMediaKind(kind);
                        setMedia(undefined);
                        setMediaName('');
                        setRemoveMedia(true);
                      }
                    }}
                  >
                    {kind === 'audio' ? t('音频文件') : t('视频文件')}
                  </button>
                ))}
              </div>
              <FilePicker
                kind={mediaKind}
                disabled={mediaAvailable === false}
                onBlocked={() => showMediaGate(true)}
                file={media}
                savedName={mediaName}
                onChoose={(file) => {
                  setMedia(file);
                  setRemoveMedia(false);
                }}
                onRemove={() => {
                  setMedia(undefined);
                  setMediaName('');
                  setRemoveMedia(true);
                }}
                onError={setError}
              />
              {mediaGate ? (
                <CapabilityGate capability={mediaCapability} onRefresh={refresh} />
              ) : null}
              <button
                type="button"
                className="button button--outline button--small link-import-side__ocr"
                aria-expanded={ocrGate}
                aria-disabled={subtitleCapability?.status !== 'ready' || undefined}
                onClick={() => {
                  setOcrGate(!ocrGate);
                  if (subtitleCapability?.status === 'ready' && mediaKind !== 'video') {
                    setMediaKind('video');
                    setMedia(undefined);
                    setMediaName('');
                    setRemoveMedia(true);
                  }
                }}
              >
                <ScanText size={16} />
                {t('视频画面字幕转字幕', 'Extract on-screen subtitles')}
                {subtitleCapability?.status !== 'ready' ? (
                  <span className="link-import-channel__status">
                    {t('需安装组件', 'Setup required')}
                  </span>
                ) : null}
              </button>
              {ocrGate ? (
                subtitleCapability?.status === 'ready' ? (
                  <p>
                    {t(
                      '导入视频后，在原文获取中选取字幕区域并提取。',
                      'After import, choose a caption region under Get transcript.',
                    )}
                  </p>
                ) : (
                  <CapabilityGate capability={subtitleCapability} onRefresh={refresh} />
                )
              ) : null}
            </section>
            <section className="local-import-input" aria-labelledby="import-transcript-title">
              <div className="local-import-header">
                <h2 id="import-transcript-title">{t('配套文字', 'Transcript')}</h2>
                <span>{t('可选', 'Optional')}</span>
              </div>
              <div className="local-import-tabs" role="group" aria-label={t('配套文字来源')}>
                {(['paste', 'subtitle', 'document'] as const).map((source) => (
                  <button
                    className="button button--quiet button--small"
                    type="button"
                    key={source}
                    aria-pressed={textSource === source}
                    onClick={() => chooseTextSource(source)}
                  >
                    {source === 'paste'
                      ? t('粘贴原文')
                      : source === 'subtitle'
                        ? t('字幕文件')
                        : t('文字文档')}
                  </button>
                ))}
              </div>
              {textSource === 'paste' ? (
                <label className="field-label">
                  {t('粘贴文字或字幕')}
                  <textarea
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                    rows={5}
                    placeholder={t('粘贴英文原文，或完整的 SRT / WebVTT 字幕。')}
                  />
                </label>
              ) : (
                <FilePicker
                  kind={textSource}
                  file={document}
                  savedName={documentName}
                  onChoose={(file) => {
                    setDocument(file);
                    setRemoveDocument(false);
                  }}
                  onRemove={() => {
                    setDocument(undefined);
                    setDocumentName('');
                    setRemoveDocument(true);
                  }}
                  onError={setError}
                />
              )}
              {textSource === 'document' ? (
                <Link className="text-link" to="/discover?tab=ocr">
                  {t('扫描件或图片请使用文档 OCR', 'Use document OCR for scans or images')}
                </Link>
              ) : null}
            </section>
          </div>
        </section>
        <aside className="import-side">
          <h2>
            <ClipboardList size={17} aria-hidden="true" />
            {taskId ? t('保存更改') : t('解析任务准备')}
          </h2>
          <dl className="local-import-summary">
            <dt>{t('媒体')}</dt>
            <dd>{media?.name || mediaName || t('未添加，可稍后补充')}</dd>
            <dt>{t('正文')}</dt>
            <dd>
              {textSource === 'paste'
                ? text.trim()
                  ? t('已粘贴 {0} 字符', undefined, [text.length])
                  : t('未添加')
                : document?.name || documentName || t('未选择文件')}
            </dd>
          </dl>
          <label className="local-import-autostart">
            <input
              type="checkbox"
              checked={autoStart}
              onChange={(event) => setAutoStart(event.target.checked)}
            />
            <span>{taskId ? t('保存后重新开始解析') : t('创建后立即开始解析')}</span>
          </label>
          <button
            className="button button--primary button--full"
            type="submit"
            disabled={busy || (!!taskId && !version)}
          >
            <ListPlus size={17} />
            {busy
              ? t('正在上传并保存…')
              : taskId
                ? autoStart
                  ? t('保存并重新解析')
                  : t('保存参数')
                : autoStart
                  ? t('创建并开始解析')
                  : t('保存为待开始任务')}
          </button>
          <p>
            {t(
              '可在处理任务中查看进度、修改参数或重新解析。',
              'View progress, edit options, or restart parsing from Tasks.',
            )}
          </p>
        </aside>
      </form>
      {!taskId ? (
        <details className="import-main exam-pack-import-disclosure">
          <StudioSummary>
            {t('导入剑桥雅思 / 托福 TPO 材料包', 'Import Cambridge IELTS / TOEFL TPO packs')}
          </StudioSummary>
          <ExamPackImport
            collectionId={collectionId}
            onCollectionChange={setCollectionId}
            mediaCapability={mediaCapability}
            onRefresh={refresh}
          />
        </details>
      ) : null}
    </div>
  );
}
