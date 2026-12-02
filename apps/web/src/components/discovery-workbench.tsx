import { Link2, ScanText, Upload } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { DocumentParseMode } from '@listening/contracts';
import { useApi } from '../api/context';
import { useLanguage } from '../i18n/context';
import { CapabilityGate, useImportCapabilities } from './capability-gate';
import { CollectionPicker } from './collection-picker';
import { CuratedSourcesPanel } from './curated-sources-panel';
import { FilePicker } from './file-picker';
import { LinkImportHub } from './link-import-hub';
import { StudioOption, StudioSelect } from './studio-select';
import { StudioSummary } from './studio-summary';
import './discovery-workbench.css';

function DocumentImport() {
  const api = useApi();
  const { t, locale } = useLanguage();
  const navigate = useNavigate();
  const { capabilities, refresh } = useImportCapabilities();
  const ocr = capabilities?.find((view) => view.id === 'document-ocr');
  const blocked = ocr?.status !== 'ready';
  const [gated, showGate] = useState(false);
  const [kind, setKind] = useState<'file' | 'url'>('file');
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [language, setLanguage] = useState('en');
  const [parseMode, setParseMode] = useState<DocumentParseMode>('auto');
  const [collectionId, setCollection] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    if (blocked) {
      showGate(true);
      return;
    }
    setError('');
    if (kind === 'file' && (!file || !file.size || file.size > 50 * 1024 * 1024)) {
      setError(
        t('请选择非空且不超过 50 MB 的文档文件。', 'Choose a document between 1 byte and 50 MB.'),
      );
      return;
    }
    try {
      if (kind === 'url') {
        const link = new URL(url.trim());
        if (link.protocol !== 'https:' || link.username || link.password)
          throw new Error('Invalid HTTPS URL.');
      }
      setBusy(true);
      const result = await api.importOcr({
        ...(kind === 'file' && file ? { document: file } : { url: url.trim() }),
        title: title.trim() || undefined,
        language: language.trim() || 'en',
        parseMode,
        collectionId,
      });
      navigate(result.jobId ? '/jobs?task=' + encodeURIComponent(result.jobId) : '/jobs');
    } catch (reason) {
      const detail = reason instanceof Error ? t(reason.message) : '';
      const fallback = t(
        '无法开始文档解析，请检查文件或链接。',
        'Could not start document parsing. Check the file or link.',
      );
      setError(!detail || (locale === 'en' && /\p{Script=Han}/u.test(detail)) ? fallback : detail);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="discovery-workbench__panel">
      <div className="discovery-workbench__panel-heading">
        <div>
          <h2>{t('文档解析', 'Document parsing')}</h2>
          <p>
            {t(
              '从扫描件、图片或文档提取正文。',
              'Extract transcripts from scanned pages, images, or documents.',
            )}
          </p>
        </div>
      </div>
      <div
        className="discovery-workbench__source-toggle"
        role="group"
        aria-label={t('文档来源', 'Document source')}
      >
        <button
          type="button"
          className={kind === 'file' ? 'is-active' : ''}
          aria-pressed={kind === 'file'}
          onClick={() => setKind('file')}
        >
          <Upload size={15} />
          {t('上传文件', 'Upload file')}
        </button>
        <button
          type="button"
          className={kind === 'url' ? 'is-active' : ''}
          aria-pressed={kind === 'url'}
          onClick={() => setKind('url')}
        >
          <Link2 size={15} />
          {t('文档链接', 'Document link')}
        </button>
      </div>
      <form
        className="discovery-workbench__form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {kind === 'file' ? (
          <FilePicker
            label={t('文档文件', 'Document file')}
            variant="dropzone"
            accept=".pdf,.png,.jpg,.jpeg,.webp,.docx,.pptx"
            hint={t(
              '支持 PDF、PNG、JPG、WEBP、DOCX 和 PPTX，最大 50 MB',
              'PDF, PNG, JPG, WebP, DOCX and PPTX, up to 50 MB',
            )}
            file={file}
            onChange={setFile}
          />
        ) : (
          <label className="field-label">
            {t('文档链接', 'Document link')}
            <input
              value={url}
              inputMode="url"
              placeholder="https://example.com/document.pdf"
              onChange={(event) => setUrl(event.target.value)}
            />
          </label>
        )}
        <CollectionPicker value={collectionId} onChange={setCollection} />
        <details>
          <StudioSummary>{t('微调本次参数', 'Override for this import')}</StudioSummary>
          <div className="discovery-workbench__field-grid">
            <label className="field-label">
              {t('标题（可选）', 'Title (optional)')}
              <input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                maxLength={300}
              />
            </label>
            <label className="field-label">
              {t('文档语言', 'Document language')}
              <input
                value={language}
                onChange={(event) => setLanguage(event.target.value)}
                maxLength={20}
              />
            </label>
            <label className="field-label">
              {t('本次解析方式', 'Parsing method')}
              <StudioSelect
                value={parseMode}
                onValueChange={(value) => setParseMode(value as DocumentParseMode)}
              >
                <StudioOption value="auto">{t('跟随设置', 'Use settings')}</StudioOption>
                <StudioOption value="ocr">{t('OCR 文字识别', 'OCR / Pipeline')}</StudioOption>
                <StudioOption value="vlm">{t('MinerU VLM 结构解析', 'MinerU VLM')}</StudioOption>
              </StudioSelect>
            </label>
          </div>
        </details>
        {error ? (
          <p className="inline-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="discovery-workbench__actions">
          <button
            type="submit"
            className="button button--primary"
            aria-disabled={blocked || undefined}
            aria-expanded={gated}
            disabled={busy}
          >
            <ScanText size={16} />
            {busy ? t('提交中…', 'Submitting…') : t('提交文档解析任务', 'Create document task')}
            {blocked && ocr ? <small>{t('需配置服务', 'Setup required')}</small> : null}
          </button>
        </div>
        {blocked && gated ? <CapabilityGate capability={ocr} onRefresh={refresh} /> : null}
      </form>
    </section>
  );
}

function CuratedImport() {
  const [collection, setCollection] = useState<string | null>(null);
  return (
    <div className="page-stack">
      <CollectionPicker value={collection} onChange={setCollection} />
      <CuratedSourcesPanel collectionId={collection ?? undefined} />
    </div>
  );
}

export function DiscoveryWorkbench({ activeTab }: { activeTab: 'sources' | 'url' | 'ocr' }) {
  if (activeTab === 'sources') return <CuratedImport />;
  if (activeTab === 'ocr') return <DocumentImport />;
  return <LinkImportHub />;
}
