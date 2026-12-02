import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { processingRequest } from '../api/processing';
import { useCopy } from '../i18n/context';
import { FilePicker } from './file-picker';
import './audio-regions.css';

type ImportTarget = 'review' | 'timing';

export function TranscriptAttachment({
  materialId,
  revisionId,
  canTime = false,
  onImported,
}: {
  materialId: string;
  revisionId: string | null;
  /** The material has audio: offer to time the sentences by hand right after the import. */
  canTime?: boolean;
  onImported?: () => void;
}) {
  const t = useCopy();
  const navigate = useNavigate();
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState('');
  const [pending, setPending] = useState<ImportTarget | null>(null);
  const [keepTranslations, setKeepTranslations] = useState(true);
  const [error, setError] = useState('');
  const busy = pending !== null;
  async function importTranscript(target: ImportTarget) {
    setPending(target);
    setError('');
    try {
      if (file && (!/\.(srt|vtt|ass|ssa|txt)$/i.test(file.name) || file.size > 50 * 1024 * 1024))
        throw new Error('请选择不超过 50 MB 的 SRT、VTT、ASS/SSA 或 TXT 文件。');
      const form = new FormData();
      form.set('expectedRevisionId', revisionId ?? '');
      if (revisionId) form.set('keepTranslations', String(keepTranslations));
      if (file) form.set('document', file);
      else form.set('text', text);
      const result = await processingRequest<{ revisionId: string }>(
        `/materials/${materialId}/transcript`,
        { method: 'POST', body: form },
      );
      onImported?.();
      navigate(
        `/materials/${materialId}/edit?revision=${result.revisionId}` +
          (target === 'timing' ? '&step=transcript&timing=manual' : ''),
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '导入字幕失败');
    } finally {
      setPending(null);
    }
  }
  const empty = !file && !text.trim();
  return (
    <section className="transcript-attachment" aria-label={t('导入原文内容')}>
      <p>
        {t(
          '可使用平台或沉浸式翻译导出的英文原文 SRT / VTT / ASS，也可导入 TXT 或粘贴原文。字幕时间会保留；双语内容请先核对，中文译文不会自动变为英文答案。导入会创建待校对的新版本。',
        )}
        {canTime ? t('只有文字没有时间时，可以导入后边听边按键自己打时间轴。') : ''}
      </p>
      <FilePicker
        label={t('选择配套字幕或原文')}
        accept=".srt,.vtt,.ass,.ssa,.txt"
        hint={t('SRT、VTT、ASS/SSA 或 TXT，最大 50 MB')}
        file={file}
        disabled={busy}
        onChange={(picked) => {
          setFile(picked);
          setError('');
        }}
      />
      <label className="text-processing-settings__field">
        <span>{t('或粘贴原文／SRT／VTT')}</span>
        <textarea
          rows={4}
          value={text}
          disabled={busy || Boolean(file)}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      {revisionId ? (
        <label className="transcript-attachment__keep">
          <input
            type="checkbox"
            checked={keepTranslations}
            disabled={busy}
            onChange={(event) => setKeepTranslations(event.target.checked)}
          />
          {t('保留现有译文（按时间移到新句子，旧版本不变）')}
        </label>
      ) : null}
      {error ? (
        <p role="alert" className="inline-error">
          {t(error)}
        </p>
      ) : null}
      <div className="transcript-attachment__actions">
        <button
          type="button"
          className="button button--primary button--small"
          disabled={busy || empty}
          onClick={() => void importTranscript('review')}
        >
          {pending === 'review' ? t('正在解析字幕…') : t('导入为新原文版本')}
        </button>
        {canTime ? (
          <button
            type="button"
            className="button button--outline button--small"
            disabled={busy || empty}
            data-tooltip={t('导入后进入手动打轴：播放音频，每句开口时按键')}
            onClick={() => void importTranscript('timing')}
          >
            {pending === 'timing' ? t('正在解析字幕…') : t('导入后自己打时间轴')}
          </button>
        ) : null}
      </div>
    </section>
  );
}
