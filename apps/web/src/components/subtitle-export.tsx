import type {
  GenerateTranslationsInput,
  SubtitleExportFormat,
  SubtitleExportPreview,
} from '@listening/contracts';
import { Download, FileDown, WandSparkles } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { translationApi } from '../api/proposed';
import { previewSubtitles, subtitleDownloadUrl } from '../api/subtitle-export';
import { useTask } from '../features/transcript-workspace/use-task';
import { useCopy } from '../i18n/context';
import { usePlatform } from '../platform/context';
import { PlatformDownloadLink, PlatformSettingsLink } from '../platform/links';
import { PreviewDialog } from './preview-dialog';
import { StudioOption, StudioSelect } from './studio-select';
import './subtitle-export.css';

const terminal = new Set(['succeeded', 'failed', 'cancelled', 'needs_review']);

export function SubtitleExportButton({
  revisionId,
  iconOnly = false,
  disabled,
}: {
  revisionId: string;
  iconOnly?: boolean;
  disabled?: boolean;
}) {
  const t = useCopy();
  const [open, setOpen] = useState(false);
  const label = t('导出 SRT 字幕', 'Export SRT subtitles');
  return (
    <>
      <button
        type="button"
        className={iconOnly ? 'icon-button' : 'button button--outline button--small'}
        aria-label={label}
        data-tooltip={iconOnly ? label : undefined}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <FileDown size={16} aria-hidden="true" />
        {iconOnly ? null : label}
      </button>
      {open
        ? createPortal(
            <SubtitleExportDialog
              key={revisionId}
              revisionId={revisionId}
              onClose={() => setOpen(false)}
            />,
            document.body,
          )
        : null}
    </>
  );
}

function SubtitleExportDialog({
  revisionId,
  onClose,
}: {
  revisionId: string;
  onClose: () => void;
}) {
  const t = useCopy();
  const platform = usePlatform();
  const controlId = useId();
  const [format, setFormat] = useState<SubtitleExportFormat>('source');
  const [bom, setBom] = useState(false);
  const [preview, setPreview] = useState<SubtitleExportPreview | null>(null);
  const [starting, setStarting] = useState(false);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const [actionError, setActionError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { task, error: taskError, notFound } = useTask(taskId);
  const taskStatus = task?.status;
  const refreshAfterTask = taskStatus === 'succeeded';
  const downloaded = useRef(false);
  const busy = starting || Boolean(taskId && !notFound && !terminal.has(taskStatus ?? ''));
  const ready = Boolean(
    preview?.cueCount && (format === 'source' || !preview.missingTranslationCount),
  );
  const needsTranslation = Boolean(format !== 'source' && preview?.missingTranslationCount);
  const url = subtitleDownloadUrl(revisionId, format, bom);

  useEffect(() => {
    const controller = new AbortController();
    setPreview(null);
    setPreviewError(false);
    void previewSubtitles(revisionId, format, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setPreview(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setPreviewError(true);
      });
    return () => controller.abort();
  }, [revisionId, format, attempt, refreshAfterTask]);

  useEffect(() => {
    if (!taskId || taskStatus !== 'succeeded' || !ready || !preview || downloaded.current) return;
    downloaded.current = true;
    void platform.downloadFile(url, preview.filename).catch(() => setActionError(true));
  }, [taskId, taskStatus, ready, preview, url, platform]);

  async function translateAndExport() {
    if (busy || !needsTranslation || !preview?.modelConfigured || preview.invalidTranslationCount)
      return;
    setStarting(true);
    setActionError(false);
    downloaded.current = false;
    try {
      const input: GenerateTranslationsInput = {
        scope: 'missing',
        includeExcluded: true,
        segmentIds: preview.missingSegmentIds,
      };
      const next = await translationApi.generate(revisionId, input);
      setTaskId(next.id);
    } catch {
      setActionError(true);
    } finally {
      setStarting(false);
    }
  }

  return (
    <PreviewDialog
      className="subtitle-export-dialog"
      title={t('导出 SRT 字幕', 'Export SRT subtitles')}
      onClose={onClose}
      actions={
        <>
          {needsTranslation ? (
            <button
              type="button"
              className="button button--primary"
              disabled={
                busy || !preview?.modelConfigured || Boolean(preview?.invalidTranslationCount)
              }
              onClick={() => void translateAndExport()}
            >
              <WandSparkles size={16} aria-hidden="true" />
              {t('翻译并导出', 'Translate & Export')}
            </button>
          ) : null}
          {ready && !busy ? (
            <PlatformDownloadLink
              className="button button--primary"
              href={url}
              filename={preview?.filename}
            >
              <Download size={16} aria-hidden="true" />
              {t('下载 SRT', 'Download SRT')}
            </PlatformDownloadLink>
          ) : null}
        </>
      }
    >
      <div className="subtitle-export">
        <p>
          {t(
            '字幕使用当前版本已保存的文本和时间轴。',
            'Subtitles use the saved text and cue timings from this revision.',
          )}
        </p>
        <div className="subtitle-export__controls">
          <label className="field-label" htmlFor={controlId}>
            {t('字幕内容', 'Subtitle content')}
            <StudioSelect
              id={controlId}
              value={format}
              disabled={busy}
              onValueChange={(value) => {
                setPreview(null);
                setTaskId(null);
                setActionError(false);
                setFormat(value as SubtitleExportFormat);
              }}
            >
              <StudioOption value="source">{t('仅原文', 'Source only')}</StudioOption>
              <StudioOption value="translation">{t('仅中文译文', 'Translation only')}</StudioOption>
              <StudioOption value="bilingual-en-zh">
                {t('双语（英文在上）', 'Bilingual (English first)')}
              </StudioOption>
              <StudioOption value="bilingual-zh-en">
                {t('双语（中文在上）', 'Bilingual (Chinese first)')}
              </StudioOption>
            </StudioSelect>
          </label>
          <label className="subtitle-export__encoding">
            <input
              type="checkbox"
              checked={bom}
              disabled={busy}
              onChange={(event) => setBom(event.target.checked)}
            />
            {t('使用 UTF-8 BOM', 'Include UTF-8 BOM')}
          </label>
        </div>
        <div className="subtitle-export__status" role="status">
          {preview ? (
            <>
              <p>
                {t(
                  '{0} 条已定时字幕',
                  preview.cueCount === 1 ? '{0} timed cue' : '{0} timed cues',
                  [preview.cueCount],
                )}
              </p>
              {preview.skippedCount ? (
                <p>
                  {t(
                    '跳过 {0} 条缺少有效文本或时间的字幕。',
                    '{0} cues have missing or invalid text or timings and will be skipped.',
                    [preview.skippedCount],
                  )}
                </p>
              ) : null}
              {needsTranslation ? (
                <p>
                  {t(
                    '{0} 条字幕缺少中文译文。',
                    preview.missingTranslationCount === 1
                      ? '{0} cue needs a Chinese translation.'
                      : '{0} cues need a Chinese translation.',
                    [preview.missingTranslationCount],
                  )}
                </p>
              ) : null}
              {needsTranslation && preview.invalidTranslationCount ? (
                <p>
                  {t(
                    '{0} 条已保存的译文没有可导出的文本。请在校对页修改译文。',
                    '{0} saved translations have no usable text. Edit them in transcript review.',
                    [preview.invalidTranslationCount],
                  )}
                </p>
              ) : null}
              {needsTranslation && !preview.invalidTranslationCount && !preview.modelConfigured ? (
                <PlatformSettingsLink className="text-link">
                  {t('配置句子翻译模型', 'Configure a sentence translation model')}
                </PlatformSettingsLink>
              ) : null}
            </>
          ) : !previewError ? (
            <p>{t('正在加载字幕预览…', 'Loading subtitle preview…')}</p>
          ) : null}
          {busy ? (
            <p>
              {t(
                '翻译任务已排队或正在运行。保持此窗口打开，翻译完成后将下载字幕。',
                'Translation is queued or running. Keep this dialog open to download when it finishes.',
              )}
            </p>
          ) : null}
          {taskStatus === 'succeeded' && ready ? (
            <p>
              {t(
                '译文已保存，字幕已准备好。',
                'Translations were saved and the subtitles are ready.',
              )}
            </p>
          ) : null}
        </div>
        {previewError ? (
          <p role="alert" className="inline-error">
            {t('无法加载字幕预览。', 'Could not load the subtitle preview.')}{' '}
            <button type="button" className="text-link" onClick={() => setAttempt(attempt + 1)}>
              {t('重试', 'Retry')}
            </button>
          </p>
        ) : null}
        {actionError ||
        taskError ||
        (taskStatus && taskStatus !== 'succeeded' && terminal.has(taskStatus)) ||
        (taskStatus === 'succeeded' && needsTranslation) ? (
          <p role="alert" className="inline-error">
            {t(
              '翻译或下载未完成，可以重试。',
              'Translation or download did not finish. You can retry.',
            )}
          </p>
        ) : null}
        <h3 id={controlId + '-preview'}>{t('字幕预览', 'Subtitle preview')}</h3>
        {preview?.sample ? (
          <pre
            className="subtitle-export__sample"
            aria-labelledby={controlId + '-preview'}
            tabIndex={0}
          >
            {preview.sample}
          </pre>
        ) : preview ? (
          <p>
            {t(
              '当前模式没有可预览的字幕。',
              'No subtitle cues are available to preview in this mode.',
            )}
          </p>
        ) : null}
      </div>
    </PreviewDialog>
  );
}
