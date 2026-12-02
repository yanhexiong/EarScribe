import {
  examPackTrackTitle,
  groupExamPackFiles,
  localFileExtension,
  localImportPolicy,
  type ImportCapabilityView,
  type LocalFileKind,
} from '@listening/contracts';
import { FolderOpen, LoaderCircle, Upload } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../api/context';
import { useCopy } from '../i18n/context';
import { CapabilityGate } from './capability-gate';
import { CollectionPicker } from './collection-picker';
import { StudioSummary } from './studio-summary';
import './exam-pack-import.css';

const filePath = (file: File) => file.webkitRelativePath || file.name;
const fileKinds = Object.entries(localImportPolicy) as [
  LocalFileKind,
  (typeof localImportPolicy)[LocalFileKind],
][];

function fileKind(file: File): LocalFileKind | undefined {
  const extension = localFileExtension(file.name);
  return fileKinds.find(([, entry]) =>
    (entry.extensions as readonly string[]).includes(extension),
  )?.[0];
}

export function ExamPackImport({
  collectionId,
  onCollectionChange,
  mediaCapability,
  onRefresh,
}: {
  collectionId: string | null;
  onCollectionChange: (collectionId: string | null) => void;
  mediaCapability?: ImportCapabilityView;
  onRefresh: () => void;
}) {
  const t = useCopy();
  const api = useApi();
  const filesId = useId();
  const folderId = useId();
  const [files, setFiles] = useState<File[]>([]);
  const [queued, setQueued] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [mediaGate, setMediaGate] = useState(false);
  const plan = useMemo(() => {
    const { groups, unmatched } = groupExamPackFiles(files, filePath);
    return {
      unmatched,
      groups: groups.map((group) => ({
        ...group,
        tracks: group.tracks.map((track) => {
          const media = track.files.filter((file) =>
            ['audio', 'video'].includes(fileKind(file) ?? ''),
          );
          const documents = track.files.filter((file) =>
            ['document', 'subtitle'].includes(fileKind(file) ?? ''),
          );
          return {
            id: group.id + ':' + track.id,
            label: examPackTrackTitle(track.metadata),
            media: media[0],
            document: documents[0],
            ambiguous: media.length > 1 || documents.length > 1,
          };
        }),
      })),
    };
  }, [files]);
  const pending = plan.groups.flatMap((group) =>
    group.tracks
      .filter((track) => !queued.has(track.id) && !track.ambiguous)
      .map((track) => ({ ...track, group: group.title })),
  );
  const blocked = pending.some((track) => track.media) && mediaCapability?.status !== 'ready';

  function selectFiles(list: FileList | null) {
    if (!list?.length) return;
    setFiles(Array.from(list).filter((file) => fileKind(file)));
    setQueued(new Set());
    setErrors({});
  }

  async function queueTracks() {
    if (blocked) {
      setMediaGate(true);
      return;
    }
    setBusy(true);
    setErrors({});
    try {
      for (const track of pending) {
        try {
          const mediaKind = track.media && fileKind(track.media) === 'video' ? 'video' : 'audio';
          await api.createLocalImportTask({
            title: track.group + ' · ' + track.label,
            language: 'en',
            format: 'auto',
            media: track.media,
            mediaKind,
            document: track.document,
            examPackPath: filePath(track.media ?? track.document!),
            collectionId,
            autoStart: true,
          });
          setQueued((current) => new Set(current).add(track.id));
        } catch (error) {
          setErrors((current) => ({
            ...current,
            [track.id]:
              error instanceof Error
                ? t(error.message)
                : t('无法提交导入任务。', 'Could not queue the import.'),
          }));
        }
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="exam-pack-import" aria-labelledby={filesId + '-heading'}>
      <h2 id={filesId + '-heading'}>{t('本地考试材料包', 'Local exam packs')}</h2>
      <p>
        {t(
          '根据文件和文件夹名称识别 Cambridge IELTS 4–19 的 Test / Part，以及 TOEFL TPO 1–75 的 Conversation / Lecture。将同一音轨的录音和原文放在一起选择。',
          'File and folder names identify Cambridge IELTS 4–19 Tests and Parts or TOEFL TPO 1–75 Conversations and Lectures. Select the recording and transcript for each track together.',
        )}
      </p>
      <CollectionPicker value={collectionId} onChange={onCollectionChange} />
      <div className="exam-pack-import__actions">
        <input
          className="exam-pack-import__input"
          ref={(input) => input?.setAttribute('webkitdirectory', '')}
          type="file"
          id={folderId}
          multiple
          disabled={busy}
          onChange={(event) => {
            selectFiles(event.currentTarget.files);
            event.currentTarget.value = '';
          }}
        />
        <label htmlFor={folderId} className="button button--outline">
          <FolderOpen size={16} />
          {t('选择文件夹', 'Choose folder')}
        </label>
        <input
          className="exam-pack-import__input"
          type="file"
          id={filesId}
          multiple
          disabled={busy}
          onChange={(event) => {
            selectFiles(event.currentTarget.files);
            event.currentTarget.value = '';
          }}
        />
        <label htmlFor={filesId} className="button button--outline">
          <Upload size={16} />
          {t('选择文件', 'Choose files')}
        </label>
      </div>
      {plan.unmatched.length ? (
        <p role="status">
          {t('{0} 个文件未识别到考试音轨。', 'Unmatched files: {0}', [plan.unmatched.length])}
        </p>
      ) : null}
      {plan.groups.map((group, index) => (
        <details key={group.id} className="exam-pack-import__group" open={index === 0}>
          <StudioSummary>
            {group.title} · {t('{0} 轨', 'Tracks: {0}', [group.tracks.length])}
          </StudioSummary>
          <ul>
            {group.tracks.map((track) => (
              <li key={track.id}>
                <strong>{track.label}</strong>
                <span>{[track.media?.name, track.document?.name].filter(Boolean).join(' · ')}</span>
                {track.ambiguous ? (
                  <span role="status">
                    {t(
                      '存在多个录音或多个原文，请重新选择。',
                      'Choose one recording and one transcript for this track.',
                    )}
                  </span>
                ) : null}
                {queued.has(track.id) ? (
                  <span role="status">{t('已加入队列', 'Queued')}</span>
                ) : null}
                {errors[track.id] ? <span role="alert">{errors[track.id]}</span> : null}
              </li>
            ))}
          </ul>
        </details>
      ))}
      {plan.groups.length ? (
        <div className="exam-pack-import__actions">
          <button
            type="button"
            className="button button--primary"
            disabled={!pending.length || busy}
            aria-disabled={blocked || undefined}
            onClick={() => void queueTracks()}
          >
            {busy ? <LoaderCircle size={16} className="spin" /> : <Upload size={16} />}
            {t('提交 {0} 条导入任务', 'Queue {0} import tasks', [pending.length])}
            {blocked && mediaCapability ? <small>{t('需安装组件', 'Setup required')}</small> : null}
          </button>
          {queued.size ? <Link to="/jobs">{t('查看导入任务', 'View import tasks')}</Link> : null}
        </div>
      ) : null}
      {blocked && mediaGate ? (
        <CapabilityGate capability={mediaCapability} onRefresh={onRefresh} />
      ) : null}
    </section>
  );
}
