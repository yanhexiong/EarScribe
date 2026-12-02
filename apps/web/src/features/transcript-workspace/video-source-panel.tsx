import { useCopy } from '../../i18n/context';
import { createPortal } from 'react-dom';
import { Check, Download, LoaderCircle, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { taskApi } from '../../api/task-api';
import { formatDuration } from '../../lib/format';
import { TaskBanner } from './task-banner';
import { useTask } from './use-task';
import { BackendPendingError, subtitleOcrApi, type VideoSourceView } from '../../api/proposed';
import './video-source-panel.css';
import { ComponentDependency, useMediaTools } from '../../components/component-dependencies';

export interface SubtitleVideoSourcePanelProps {
  materialId: string;
  bannerTarget?: HTMLElement | null;
  sourceUrl: string | null;
  disabled?: boolean;
  onReady: (source: VideoSourceView) => void;
}

export function SubtitleVideoSourcePanel({
  materialId,
  bannerTarget,
  sourceUrl,
  disabled = false,
  onReady,
}: SubtitleVideoSourcePanelProps) {
  const t = useCopy();
  const mediaAvailable = useMediaTools();
  const [source, setSource] = useState<VideoSourceView | null>(null);
  const [pending, setPending] = useState(false);
  const [sourceError, setSourceError] = useState('');
  const [fetchTaskId, setFetchTaskId] = useState<string | null>(null);
  const [taskDismissed, setTaskDismissed] = useState(false);
  const [submittingFetch, setSubmittingFetch] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [uploadElapsed, setUploadElapsed] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadController = useRef<AbortController | null>(null);
  const uploadStartedAt = useRef<number | null>(null);
  const sourceRequest = useRef(0);
  const onReadyRef = useRef(onReady);
  const fetchState = useTask(fetchTaskId);
  const fetchTask = fetchState.task;

  useEffect(() => {
    onReadyRef.current = onReady;
  }, [onReady]);

  const refreshSource = useCallback(async () => {
    const requestId = ++sourceRequest.current;
    try {
      const next = await subtitleOcrApi.getVideoSource(materialId);
      if (sourceRequest.current !== requestId) return;
      setSource(next);
      setPending(false);
      setSourceError('');
      if (next.fetchJobId) {
        setFetchTaskId((current) => current ?? next.fetchJobId);
        setTaskDismissed(false);
      }
      if (next.status === 'ready') onReadyRef.current(next);
    } catch (reason) {
      if (sourceRequest.current !== requestId) return;
      if (reason instanceof BackendPendingError) setPending(true);
      else setSourceError(reason instanceof Error ? reason.message : '视频画面状态读取失败。');
    }
  }, [materialId]);

  useEffect(() => {
    setSource(null);
    setFetchTaskId(null);
    setTaskDismissed(false);
    void refreshSource();
    return () => {
      sourceRequest.current += 1;
      uploadController.current?.abort();
    };
  }, [refreshSource]);

  useEffect(() => {
    if (
      fetchTask?.status === 'succeeded' ||
      fetchTask?.status === 'failed' ||
      fetchTask?.status === 'cancelled'
    )
      void refreshSource();
  }, [fetchTask?.status, refreshSource]);

  useEffect(() => {
    if (!uploading || uploadStartedAt.current === null) return;
    const update = () =>
      setUploadElapsed(Math.floor((Date.now() - uploadStartedAt.current!) / 1000));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [uploading]);

  async function fetchVideo() {
    setSubmittingFetch(true);
    setSourceError('');
    setTaskDismissed(false);
    try {
      const created = await subtitleOcrApi.fetchVideo(materialId);
      setFetchTaskId(created.id);
      await refreshSource();
    } catch (reason) {
      setSourceError(reason instanceof Error ? reason.message : '下载视频画面任务创建失败。');
    } finally {
      setSubmittingFetch(false);
    }
  }

  async function uploadVideo(file?: File) {
    if (!file) return;
    uploadController.current?.abort();
    const controller = new AbortController();
    uploadController.current = controller;
    uploadStartedAt.current = Date.now();
    setUploadElapsed(0);
    setUploading(true);
    setUploadError('');
    try {
      const next = await subtitleOcrApi.uploadVideo(materialId, file, controller.signal);
      setSource(next);
      setSourceError('');
      if (next.status === 'ready') {
        onReadyRef.current(next);
      } else if (next.status === 'downloading' && next.fetchJobId) {
        setFetchTaskId(next.fetchJobId);
        setTaskDismissed(false);
      }
    } catch (reason) {
      setUploadError(
        controller.signal.aborted
          ? '视频上传已取消。'
          : reason instanceof Error
            ? reason.message
            : '视频文件上传失败。',
      );
    } finally {
      if (uploadController.current === controller) uploadController.current = null;
      uploadStartedAt.current = null;
      setUploading(false);
      setUploadElapsed(0);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  const ready = source?.status === 'ready';
  const status = pending
    ? '视频画面服务尚未就绪。'
    : !source
      ? '正在检查视频画面…'
      : source.status === 'ready'
        ? `画面已就绪${source.width && source.height ? ` · ${source.width}×${source.height}` : ''}${source.durationMs ? ` · ${formatDuration(source.durationMs)}` : ''}`
        : source.status === 'downloading'
          ? '画面下载任务处理中，可离开本页。'
          : source.status === 'downloadable'
            ? '视频平台未提供字幕轨，可下载画面并识别内嵌字幕。'
            : source.reason || '需要原始视频文件才能识别内嵌字幕。';

  const visibleTaskId = source?.status === 'downloading' ? source.fetchJobId : fetchTaskId;
  const banner =
    visibleTaskId && !taskDismissed ? (
      <TaskBanner
        taskId={visibleTaskId}
        title={t('视频画面处理')}
        successText={() => '视频画面已就绪。'}
        failureAction={
          source?.status === 'downloadable' ? (
            <button
              type="button"
              className="button button--outline button--small"
              onClick={() => void fetchVideo()}
            >
              {t('重试下载')}
            </button>
          ) : undefined
        }
        onDismiss={() => setTaskDismissed(true)}
      />
    ) : null;

  return (
    <section className="transcript-video-source" aria-label={t('视频画面状态')}>
      <p className="transcript-video-source__status" role="status">
        {ready ? <Check size={16} aria-hidden="true" /> : null}
        {t(status)}
      </p>
      {banner && bannerTarget ? createPortal(banner, bannerTarget) : banner}
      {sourceError ? (
        <p className="transcript-video-source__error" role="alert">
          {t(sourceError)}
        </p>
      ) : null}
      {uploadError ? (
        <p className="transcript-video-source__error" role="alert">
          {t(uploadError)}
        </p>
      ) : null}
      {mediaAvailable === false ? (
        <ComponentDependency>
          {t('导入视频画面与抽帧需先下载媒体处理工具（FFmpeg）。')}
        </ComponentDependency>
      ) : null}
      {uploading ? (
        <div className="transcript-video-source__upload" role="status">
          <span>{t('视频文件处理中，已等待 {0} 秒。', undefined, [uploadElapsed])}</span>
          <button
            type="button"
            className="button button--quiet button--small"
            onClick={() => uploadController.current?.abort()}
          >
            {t('取消上传')}
          </button>
        </div>
      ) : null}
      <div className="transcript-video-source__actions">
        {source?.status === 'downloadable' ? (
          <button
            type="button"
            className="button button--outline button--small"
            disabled={disabled || mediaAvailable === false || submittingFetch || fetchState.loading}
            onClick={() => void fetchVideo()}
          >
            {submittingFetch ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}
            {t('下载视频画面')}
          </button>
        ) : null}
        {source?.status === 'upload_required' ? (
          <>
            <input
              ref={fileInput}
              className="visually-hidden"
              type="file"
              tabIndex={-1}
              disabled={mediaAvailable === false}
              accept=".mp4,.webm,.mov,.mkv,.avi,.m4v,video/*"
              onChange={(event) => void uploadVideo(event.target.files?.[0])}
            />
            <button
              type="button"
              className="button button--outline button--small"
              disabled={disabled || uploading || mediaAvailable === false}
              onClick={() => fileInput.current?.click()}
            >
              <Upload size={15} />
              {t('选择原视频文件')}
            </button>
          </>
        ) : null}
        {source?.status === 'unsupported' && sourceUrl ? (
          <Link className="text-link" to="/discover">
            {t('返回材料导入')}
          </Link>
        ) : null}
      </div>
    </section>
  );
}
