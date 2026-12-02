import { useCopy } from '../i18n/context';
import { UnitDictation } from '../components/unit-dictation';
import { UnitReview } from '../components/unit-review';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { SessionDetail, SessionDraft } from '@listening/contracts';
import { useApi } from '../api/context';
import { clearOfflineDraft, readOfflineDraft, writeOfflineDraft } from '../api/offline-drafts';
import { ErrorState, LoadingState } from '../components/feedback';
import { playbackRange } from '../lib/playback-range';
import './correction-analysis.css';

type SessionView = SessionDetail & { mediaId?: string };
type DictationDraftInput = Pick<SessionDraft, 'answersByBlank' | 'skippedBlankIds'>;

function pendingDraftInput(input: DictationDraftInput, attempts: SessionDetail['attempts']) {
  const submitted = new Set(attempts.flatMap((attempt) => attempt.outcomes.map((o) => o.blankId)));
  const answersByBlank = Object.fromEntries(
    Object.entries(input.answersByBlank).filter(([id]) => !submitted.has(id)),
  );
  return {
    answersByBlank,
    skippedBlankIds: (input.skippedBlankIds ?? []).filter(
      (id) => !submitted.has(id) && !answersByBlank[id],
    ),
  };
}

export function DictationPage() {
  const t = useCopy();
  const api = useApi();
  const { sessionId = '' } = useParams();
  const audioRef = useRef<HTMLAudioElement>(null);
  const unitSubmission = useRef<import('@listening/contracts').SubmitUnitInput | null>(null);
  const saveTimer = useRef<number | undefined>(undefined);
  const lastPosition = useRef(0);
  const draftRef = useRef<SessionDraft | null>(null);
  const sessionRef = useRef<SessionView | null>(null);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const resumePosition = useRef<{ segmentId: string; positionMs: number } | null>(null);
  const [session, setSession] = useState<SessionView | null>(null);
  const [draft, setDraft] = useState<SessionDraft | null>(null);
  const [draftInput, setDraftInput] = useState<ReturnType<typeof pendingDraftInput>>({
    answersByBlank: {},
    skippedBlankIds: [],
  });
  const [segmentIndex, setSegmentIndex] = useState(0);
  const [reviewDone, setReviewDone] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [autoSave, setAutoSave] = useState(true);
  const [error, setError] = useState('');
  const [saveMessage, setSaveMessage] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [detail, settings] = await Promise.all([
        api.getSession(sessionId) as Promise<SessionView>,
        api.getSettings().catch(() => null),
      ]);
      const localDraft = await readOfflineDraft(sessionId).catch(() => undefined);
      const localIsNewer = Boolean(
        localDraft && Date.parse(localDraft.savedAt) > Date.parse(detail.draft.updatedAt),
      );
      const sourceAnswers = localIsNewer
        ? { ...detail.draft.answersByBlank, ...localDraft?.answersByBlank }
        : detail.draft.answersByBlank;
      const skippedBlankIds = localIsNewer
        ? (localDraft?.skippedBlankIds ?? detail.draft.skippedBlankIds)
        : detail.draft.skippedBlankIds;
      const currentSegmentId = localIsNewer
        ? localDraft?.currentSegmentId
        : detail.session.currentSegmentId;
      if (localIsNewer && localDraft) detail.draft.audioPositionMs = localDraft.audioPositionMs;
      setSession(detail);
      sessionRef.current = detail;
      setDraft(detail.draft);
      draftRef.current = detail.draft;
      setDraftInput(
        pendingDraftInput({ answersByBlank: sourceAnswers, skippedBlankIds }, detail.attempts),
      );
      const savedIndex = currentSegmentId
        ? detail.segments.findIndex((segment) => segment.id === currentSegmentId)
        : -1;
      setSegmentIndex(Math.max(0, savedIndex));
      resumePosition.current =
        localIsNewer && localDraft?.currentSegmentId
          ? { segmentId: localDraft.currentSegmentId, positionMs: localDraft.audioPositionMs }
          : null;
      setSpeed(settings?.preferences.playbackRate ?? 1);
      setAutoSave(settings?.preferences.autoSave ?? true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '听写会话无法加载');
    } finally {
      setLoading(false);
    }
  }, [api, sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  const segments = session?.segments ?? [];
  const currentSegment = segments[segmentIndex];
  const mediaId = session?.mediaId;

  useEffect(() => {
    if (!currentSegment) return;
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      const startMs = playbackRange(currentSegment)?.startMs ?? currentSegment.timeStartMs;
      if (startMs != null) audio.currentTime = startMs / 1000;
      if (resumePosition.current?.segmentId === currentSegment.id) {
        audio.currentTime = resumePosition.current.positionMs / 1000;
        resumePosition.current = null;
      }
    }
  }, [currentSegment?.id]);

  const save = useCallback(
    async (nextAnswers: DictationDraftInput, currentSegmentId?: string | null) => {
      if (!autoSave) return;
      const currentSession = sessionRef.current;
      if (!currentSession || !draftRef.current || currentSession.session.status !== 'in_progress')
        return;
      const editableAnswers = pendingDraftInput(nextAnswers, currentSession.attempts);
      const segmentId =
        currentSegmentId === undefined ? (currentSegment?.id ?? null) : currentSegmentId;
      const audioPositionMs = Math.round((audioRef.current?.currentTime || 0) * 1000);
      const offlineDraft = {
        sessionId,
        savedAt: new Date().toISOString(),
        ...editableAnswers,
        currentSegmentId: segmentId,
        audioPositionMs,
      };
      const localDraftSaved = await writeOfflineDraft(offlineDraft).then(
        () => true,
        () => false,
      );
      const operation = saveQueue.current.then(async () => {
        const latestDraft = draftRef.current;
        if (!latestDraft) return;
        setSaving(true);
        try {
          const saved = await api.saveDraft({
            sessionId,
            expectedVersion: latestDraft.version,
            ...editableAnswers,
            currentSegmentId: segmentId,
            audioPositionMs,
          });
          draftRef.current = saved;
          setDraft(saved);
          const pending = await readOfflineDraft(sessionId).catch(() => undefined);
          if (pending?.savedAt === offlineDraft.savedAt)
            await clearOfflineDraft(sessionId).catch(() => undefined);
          setSaveMessage('草稿已自动保存');
          window.setTimeout(() => setSaveMessage(''), 1500);
        } catch {
          setSaveMessage(
            navigator.onLine
              ? localDraftSaved
                ? '服务器暂不可用，草稿已暂存于此设备'
                : '服务器暂不可用，本地暂存也失败了'
              : localDraftSaved
                ? '离线暂存，恢复连接后同步'
                : '离线且本地暂存失败，当前修改未确认保存',
          );
        } finally {
          setSaving(false);
        }
      });
      saveQueue.current = operation.then(
        () => undefined,
        () => undefined,
      );
      await operation;
    },
    [api, autoSave, sessionId, currentSegment?.id],
  );

  useEffect(() => {
    if (
      !autoSave ||
      !session ||
      !draft ||
      !currentSegment ||
      submitting ||
      session.session.status !== 'in_progress'
    )
      return;
    window.clearTimeout(saveTimer.current);
    void writeOfflineDraft({
      sessionId,
      savedAt: new Date().toISOString(),
      ...pendingDraftInput(draftInput, session.attempts),
      currentSegmentId: currentSegment.id,
      audioPositionMs: Math.round((audioRef.current?.currentTime || 0) * 1000),
    }).then(
      () => {
        if (!navigator.onLine) setSaveMessage('离线暂存，恢复连接后同步');
      },
      () => {
        if (!navigator.onLine) setSaveMessage('离线且本地暂存失败，当前修改未确认保存');
      },
    );
    saveTimer.current = window.setTimeout(() => void save(draftInput), 550);
    return () => window.clearTimeout(saveTimer.current);
  }, [
    draftInput,
    autoSave,
    currentSegment?.id,
    session?.session.id,
    session?.session.status,
    submitting,
  ]);

  useEffect(() => {
    if (!autoSave) return;
    function syncWhenOnline() {
      if (navigator.onLine && currentSegment) void save(draftInput, currentSegment.id);
      else setSaveMessage('正在离线暂存…');
    }
    window.addEventListener('online', syncWhenOnline);
    window.addEventListener('offline', syncWhenOnline);
    return () => {
      window.removeEventListener('online', syncWhenOnline);
      window.removeEventListener('offline', syncWhenOnline);
    };
  }, [draftInput, autoSave, currentSegment?.id, save, submitting]);

  function setAnswer(blankId: string, value: string) {
    setDraftInput((current) => ({
      answersByBlank: { ...current.answersByBlank, [blankId]: value },
      skippedBlankIds: current.skippedBlankIds.filter((id) => id !== blankId),
    }));
    setError('');
  }

  function skipBlank(blankId: string) {
    setDraftInput((current) => {
      if (current.answersByBlank[blankId]?.trim() || current.skippedBlankIds.includes(blankId))
        return current;
      return {
        answersByBlank: { ...current.answersByBlank, [blankId]: '' },
        skippedBlankIds: [...current.skippedBlankIds, blankId],
      };
    });
    setError('');
  }

  async function submitWholeUnit() {
    if (!session || submitting) return;
    setSubmitting(true);
    setError('');
    window.clearTimeout(saveTimer.current);
    audioRef.current?.pause();
    try {
      await saveQueue.current;
      const fresh = (await api.getSession(sessionId)) as SessionView;
      let completed = fresh;
      if (fresh.session.status !== 'completed') {
        if (fresh.draft.version !== draftRef.current?.version)
          throw new Error('草稿已在其他窗口更新，请刷新核对后再提交。');
        const pendingIds = new Set(
          fresh.blanks
            .filter(
              (blank) =>
                !fresh.attempts.some((attempt) =>
                  attempt.outcomes.some((outcome) => outcome.blankId === blank.id),
                ),
            )
            .map((blank) => blank.id),
        );
        const skippedBlankIds = draftInput.skippedBlankIds
          .filter((id) => pendingIds.has(id))
          .sort();
        const skipped = new Set(skippedBlankIds);
        const values = Object.fromEntries(
          [...pendingIds].map((id) => [
            id,
            skipped.has(id) ? '' : (draftInput.answersByBlank[id] ?? ''),
          ]),
        );
        const candidate = {
          sessionId,
          expectedVersion: fresh.session.version,
          answersByBlank: values,
          skippedBlankIds,
        };
        const previous = unitSubmission.current;
        if (
          !previous ||
          previous.expectedVersion !== candidate.expectedVersion ||
          JSON.stringify(previous.answersByBlank) !== JSON.stringify(values) ||
          JSON.stringify(previous.skippedBlankIds) !== JSON.stringify(skippedBlankIds)
        )
          unitSubmission.current = { ...candidate, submissionId: crypto.randomUUID() };
        completed = (await api.submitUnit(unitSubmission.current!)) as SessionView;
      }
      setSession(completed);
      sessionRef.current = completed;
      draftRef.current = completed.draft;
      setDraft(completed.draft);
      setSegmentIndex(0);
      setReviewDone(false);
      await clearOfflineDraft(sessionId).catch(() => undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '整个单元提交失败，填写内容仍然保留。');
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) return <LoadingState label={t('正在恢复听写进度')} />;
  if (error && !session)
    return (
      <div className="page-stack">
        <ErrorState message={t(error)} onRetry={() => void load()} />
        <Link to="/materials" className="text-link">
          {t('返回材料库')}
          <ArrowRight size={14} />
        </Link>
      </div>
    );
  if (!session) return null;

  const wrongTotal = session.attempts.reduce((sum, attempt) => sum + attempt.wrongBlankCount, 0);
  const blanksTotal = session.attempts.reduce(
    (sum, attempt) => sum + attempt.submittedBlankCount,
    0,
  );
  const title = session.exerciseVersion.title;

  if (session.session.status === 'in_progress') {
    return (
      <UnitDictation
        session={session}
        mediaUrl={mediaId ? api.getMediaUrl(mediaId) : undefined}
        audioRef={audioRef}
        mediaId={mediaId}
        answers={draftInput.answersByBlank}
        skippedBlankIds={draftInput.skippedBlankIds}
        setAnswer={setAnswer}
        skipBlank={skipBlank}
        initialSpeed={speed}
        onSubmit={() => void submitWholeUnit()}
        submitting={submitting}
        error={t(error)}
        saveMessage={t(saving ? '保存中…' : saveMessage)}
        onPosition={(position) => {
          if (Math.abs(position - lastPosition.current) > 5000 && !submitting) {
            lastPosition.current = position;
            void save(draftInput, currentSegment?.id);
          }
        }}
      />
    );
  }

  if (reviewDone) {
    return (
      <div className="page-stack">
        <Link className="back-link" to="/materials">
          <ArrowLeft size={15} />
          {t('返回材料库')}
        </Link>
        <section className="session-finish">
          <div className="finish-mark">
            <Check size={26} />
          </div>
          <h1>{t('本单元复盘完成')}</h1>
          <p>
            {t(
              '这轮提交了 {0} 个空，错了 {1} 个空。错误形式和原因会与历史记录一起归纳。',
              undefined,
              [blanksTotal, wrongTotal],
            )}
          </p>
          <div className="finish-actions">
            <Link className="button button--outline" to="/plan">
              {t('返回每日计划')}
            </Link>
            <Link className="button button--primary" to="/errors">
              {t('查看错词归纳')}
              <ArrowRight size={16} />
            </Link>
            <Link className="button button--outline" to="/reviews">
              {t('复习队列')}
            </Link>
          </div>
        </section>
      </div>
    );
  }

  return (
    <UnitReview
      session={session}
      mediaUrl={mediaId ? api.getMediaUrl(mediaId) : undefined}
      initialSpeed={speed}
      onSessionChange={(next) => {
        setSession(next);
        sessionRef.current = next;
      }}
      onFinish={() => setReviewDone(true)}
    />
  );
}
