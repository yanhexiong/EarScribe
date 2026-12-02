import { useShortcutOverrides, useWindowShortcuts } from '../lib/shortcut-settings';
import { actionShortcuts } from '../lib/shortcuts';
import { StudioSelect, StudioOption } from './studio-select';
import { StudioSummary } from './studio-summary';
import { useCopy } from '../i18n/context';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CircleX,
  Keyboard,
  Pause,
  Play,
  RotateCcw,
  Star,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type {
  AnalysisLabel,
  Attempt,
  BlankOutcome,
  ConfirmErrorAnalysisInput,
  ErrorDetail,
  ErrorFormTag,
  LearningCauseTag,
  PracticeSegment,
  SessionDetail,
} from '@listening/contracts';
import { useApi } from '../api/context';
import { causeLabels, formExplanations, formLabels, labelName, TagEditor } from './analysis-tags';
import { formatDuration } from '../lib/format';
import { playbackRange } from '../lib/playback-range';
import './unit-review.css';

type ReviewSession = SessionDetail & { mediaId?: string };

interface Props {
  session: ReviewSession;
  mediaUrl?: string;
  initialSpeed: number;
  onSessionChange: (session: ReviewSession) => void;
  onFinish: () => void;
}

type BlankDraft = { answer: string; formTags: ErrorFormTag[]; causeTags: LearningCauseTag[] };
type WrongEntry = { attempt: Attempt; segment: PracticeSegment; outcome: BlankOutcome };

const tokenPattern = /\{\{blank:([^}]+)\}\}/g;

function blankIdsIn(segment: PracticeSegment) {
  return [...segment.clozeText.matchAll(tokenPattern)].map((match) => match[1]!);
}

function userLabels<T extends string>(tags: T[]): AnalysisLabel<T>[] {
  return tags.map((tag) => ({
    tag,
    source: 'user',
    status: 'confirmed',
    confidence: 1,
    evidence: ['用户在单元复盘中确认'],
  }));
}

function sameDraft(left?: BlankDraft, right?: BlankDraft) {
  if (!left || !right) return left === right;
  const sorted = (values: string[]) => [...values].sort().join('|');
  return (
    left.answer === right.answer &&
    sorted(left.formTags) === sorted(right.formTags) &&
    sorted(left.causeTags) === sorted(right.causeTags)
  );
}

/** Whole-unit review after submission: results, replay and corrections on one page. */
export function UnitReview({ session, mediaUrl, initialSpeed, onSessionChange, onFinish }: Props) {
  const t = useCopy();
  const api = useApi();
  const audioRef = useRef<HTMLAudioElement>(null);
  const range = useRef<{ start: number; end: number } | null>(null);
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});
  const saveRef = useRef<HTMLButtonElement>(null);
  const submissions = useRef<Record<string, { payload: string; id: string }>>({});
  const focusedSegmentRef = useRef<string | null>(null);
  const [speed, setSpeed] = useState(initialSpeed);
  const [playing, setPlaying] = useState(false);
  const [playingSegment, setPlayingSegment] = useState<string | null>(null);
  const [focusedSegment, setFocusedSegment] = useState<string | null>(null);
  const [onlyWrong, setOnlyWrong] = useState(false);
  const [errorsByBlank, setErrorsByBlank] = useState<Record<string, ErrorDetail>>({});
  const [analysisState, setAnalysisState] = useState<'loading' | 'ready' | 'partial'>('loading');
  const [drafts, setDrafts] = useState<Record<string, BlankDraft>>({});
  const [baseline, setBaseline] = useState<Record<string, BlankDraft>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(() => new Set());
  const [favoriteBusy, setFavoriteBusy] = useState<Set<string>>(() => new Set());
  const [favoriteErrors, setFavoriteErrors] = useState<Record<string, string>>({});
  const [audioError, setAudioError] = useState('');

  const attemptBySegment = useMemo(
    () => new Map(session.attempts.map((attempt) => [attempt.segmentId, attempt])),
    [session.attempts],
  );
  const blankNumbers = useMemo(
    () =>
      new Map(session.segments.flatMap(blankIdsIn).map((blankId, index) => [blankId, index + 1])),
    [session.segments],
  );
  const wrongEntries = useMemo<WrongEntry[]>(
    () =>
      session.segments.flatMap((segment) => {
        const attempt = attemptBySegment.get(segment.id);
        if (!attempt) return [];
        const order = blankIdsIn(segment);
        return attempt.outcomes
          .filter((outcome) => !outcome.isCorrect)
          .sort((a, b) => order.indexOf(a.blankId) - order.indexOf(b.blankId))
          .map((outcome) => ({ attempt, segment, outcome }));
      }),
    [session.segments, attemptBySegment],
  );
  const blanksTotal = session.attempts.reduce((sum, a) => sum + a.submittedBlankCount, 0);
  const wrongTotal = session.attempts.reduce((sum, a) => sum + a.wrongBlankCount, 0);
  const emptyTotal = wrongEntries.filter(({ outcome }) => outcome.state === 'empty').length;
  const skippedTotal = wrongEntries.filter(({ outcome }) => outcome.state === 'skipped').length;

  const loadAll = useCallback(
    async (source: ReviewSession, keepDrafts?: Record<string, BlankDraft>) => {
      const latest = new Map<string, Record<string, string>>();
      for (const correction of source.corrections)
        latest.set(correction.attemptId, correction.answersByBlank);
      const entries = source.attempts.flatMap((attempt) =>
        attempt.outcomes
          .filter((outcome) => !outcome.isCorrect)
          .map((outcome) => ({ attemptId: attempt.id, blankId: outcome.blankId })),
      );
      const savedAnswer = (attemptId: string, blankId: string) =>
        latest.get(attemptId)?.[blankId] ?? '';
      const initial = Object.fromEntries(
        entries.map(({ attemptId, blankId }) => [
          blankId,
          keepDrafts?.[blankId] ?? {
            answer: savedAnswer(attemptId, blankId),
            formTags: [],
            causeTags: [],
          },
        ]),
      ) as Record<string, BlankDraft>;
      if (!keepDrafts) {
        setDrafts(initial);
        setBaseline(initial);
      }
      setAnalysisState('loading');
      const attemptIds = [...new Set(entries.map((entry) => entry.attemptId))];
      const results = await Promise.allSettled(attemptIds.map((id) => api.listErrors(id)));
      const byBlank: Record<string, ErrorDetail> = {};
      results.forEach((result, index) => {
        if (result.status !== 'fulfilled') return;
        for (const detail of result.value)
          if (detail.observation.attemptId === attemptIds[index])
            byBlank[detail.observation.blankId] = detail;
      });
      const analysed = (blankId: string, answer: string): BlankDraft => {
        const analysis = byBlank[blankId]?.analysis;
        return {
          answer,
          formTags: (analysis?.formLabels ?? [])
            .filter((label) => label.status !== 'rejected')
            .map((label) => label.tag),
          causeTags: (analysis?.causeLabels ?? [])
            .filter((label) => label.source === 'user' && label.status === 'confirmed')
            .map((label) => label.tag),
        };
      };
      setErrorsByBlank(byBlank);
      setBaseline(
        Object.fromEntries(
          entries.map(({ attemptId, blankId }) => [
            blankId,
            analysed(blankId, savedAnswer(attemptId, blankId)),
          ]),
        ),
      );
      // Keep anything typed while the analysis was loading.
      setDrafts((current) =>
        Object.fromEntries(
          entries.map(({ attemptId, blankId }) => {
            const typed = current[blankId]?.answer;
            const fresh = analysed(blankId, typed ?? savedAnswer(attemptId, blankId));
            return [blankId, fresh];
          }),
        ),
      );
      setAnalysisState(Object.keys(byBlank).length < entries.length ? 'partial' : 'ready');
    },
    [api],
  );

  useEffect(() => {
    void loadAll(session);
    // Reload only when a different session is shown; saves refresh explicitly.
  }, [session.session.id]);

  const dirtyAttemptIds = [
    ...new Set(
      wrongEntries
        .filter(({ outcome }) => !sameDraft(drafts[outcome.blankId], baseline[outcome.blankId]))
        .map(({ attempt }) => attempt.id),
    ),
  ];
  const correctedCount = wrongEntries.filter(({ outcome }) =>
    drafts[outcome.blankId]?.answer.trim(),
  ).length;

  function updateDraft(blankId: string, patch: Partial<BlankDraft>) {
    setDrafts((current) => ({
      ...current,
      [blankId]: { ...(current[blankId] ?? { answer: '', formTags: [], causeTags: [] }), ...patch },
    }));
    setMessage(null);
  }

  async function saveCorrections(): Promise<boolean> {
    if (!dirtyAttemptIds.length) return true;
    setSaving(true);
    setMessage(null);
    const failures: string[] = [];
    for (const attemptId of dirtyAttemptIds) {
      const entries = wrongEntries.filter(({ attempt }) => attempt.id === attemptId);
      const analysisUpdates: ConfirmErrorAnalysisInput[] = entries.flatMap(({ outcome }) => {
        const detail = errorsByBlank[outcome.blankId];
        const draft = drafts[outcome.blankId];
        if (!detail || !draft) return [];
        return [
          {
            observationId: detail.observation.id,
            expectedVersion: detail.analysis?.version ?? 0,
            lexicalKey: detail.analysis?.lexicalKey ?? detail.learningItem.lexicalKey,
            formLabels: userLabels(draft.formTags),
            causeLabels: userLabels(draft.causeTags),
          },
        ];
      });
      const input = {
        attemptId,
        analysisUpdates,
        answersByBlank: Object.fromEntries(
          entries.map(({ outcome }) => [outcome.blankId, drafts[outcome.blankId]?.answer ?? '']),
        ),
      };
      const payload = JSON.stringify(input);
      if (submissions.current[attemptId]?.payload !== payload)
        submissions.current[attemptId] = { payload, id: crypto.randomUUID() };
      try {
        await api.correctAttempt({ ...input, submissionId: submissions.current[attemptId]!.id });
      } catch (reason) {
        const index = session.segments.findIndex((s) => s.id === entries[0]?.segment.id) + 1;
        failures.push(
          t('第 {0} 句：{1}', undefined, [
            index,
            t(reason instanceof Error ? reason.message : '保存失败'),
          ]),
        );
      }
    }
    try {
      const refreshed = (await api.getSession(session.session.id)) as ReviewSession;
      onSessionChange(refreshed);
      await loadAll(refreshed, failures.length ? drafts : undefined);
    } catch {
      // The corrections were sent; a failed refresh keeps the local drafts.
    }
    setSaving(false);
    if (failures.length) {
      setMessage({
        tone: 'error',
        text: t('部分订正未保存，填写内容仍保留：{0}', undefined, [failures.join('\n')]),
      });
      return false;
    }
    setMessage({ tone: 'success', text: '订正已保存，首次判分与错空数保持不变。' });
    return true;
  }

  async function finish() {
    if (dirtyAttemptIds.length && !(await saveCorrections())) return;
    audioRef.current?.pause();
    onFinish();
  }

  function playSegment(segmentId: string | null) {
    const segment = session.segments.find((entry) => entry.id === segmentId);
    const audio = audioRef.current;
    if (!segment || !audio || !mediaUrl) return;
    const sentence = playbackRange(segment);
    if (!sentence) {
      setAudioError('这一句还没有可靠的音频定位。');
      return;
    }
    setAudioError('');
    range.current = { start: sentence.startMs / 1000, end: sentence.endMs / 1000 };
    audio.currentTime = range.current.start;
    audio.playbackRate = speed;
    setPlayingSegment(segment.id);
    void audio
      .play()
      .then(() => setPlaying(true))
      .catch(() => setAudioError('浏览器无法播放这段音频。'));
  }

  function togglePlayback() {
    const audio = audioRef.current;
    if (!audio) return;
    if (!audio.paused) {
      audio.pause();
      return;
    }
    const target = focusedSegmentRef.current ?? playingSegment ?? session.segments[0]?.id ?? null;
    if (
      range.current &&
      target === playingSegment &&
      audio.currentTime >= range.current.start &&
      audio.currentTime < range.current.end - 0.05
    )
      void audio.play().then(() => setPlaying(true));
    else playSegment(target);
  }

  const shortcuts = useShortcutOverrides();
  useWindowShortcuts(
    {
      'review.replay': () =>
        playSegment(focusedSegmentRef.current ?? playingSegment ?? session.segments[0]?.id ?? null),
      'review.playToggle': togglePlayback,
    },
    Boolean(mediaUrl),
  );

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = speed;
  }, [speed]);

  async function favorite(blankId: string) {
    if (favoriteIds.has(blankId) || favoriteBusy.has(blankId)) return;
    setFavoriteBusy((current) => new Set(current).add(blankId));
    setFavoriteErrors((current) => ({ ...current, [blankId]: '' }));
    try {
      const item = await api.createLearningItem({
        exerciseVersionId: session.exerciseVersion.id,
        blankId,
        favorite: true,
      });
      if (item.favorite) setFavoriteIds((current) => new Set(current).add(blankId));
    } catch (reason) {
      setFavoriteErrors((current) => ({
        ...current,
        [blankId]: reason instanceof Error ? reason.message : '收藏表达失败',
      }));
    } finally {
      setFavoriteBusy((current) => {
        const next = new Set(current);
        next.delete(blankId);
        return next;
      });
    }
  }

  const visibleSegments = session.segments.filter(
    (segment) => !onlyWrong || (attemptBySegment.get(segment.id)?.wrongBlankCount ?? 0) > 0,
  );
  const visibleWrong = wrongEntries.filter(({ segment }) =>
    visibleSegments.some((visible) => visible.id === segment.id),
  );

  function focusNextCorrection(blankId: string) {
    const index = visibleWrong.findIndex(({ outcome }) => outcome.blankId === blankId);
    const next = visibleWrong[index + 1];
    if (next) inputs.current[next.outcome.blankId]?.focus();
    else saveRef.current?.focus();
  }

  function originalAnswer(outcome: BlankOutcome) {
    return outcome.state === 'skipped' ? t('已跳过', 'Skipped') : outcome.answer || t('留空');
  }

  function renderSentence(segment: PracticeSegment, attempt?: Attempt) {
    const nodes: React.ReactNode[] = [];
    let cursor = 0;
    for (const match of segment.clozeText.matchAll(tokenPattern)) {
      const offset = match.index ?? 0;
      nodes.push(segment.clozeText.slice(cursor, offset));
      const outcome = attempt?.outcomes.find((item) => item.blankId === match[1]);
      nodes.push(
        outcome ? (
          <span
            className={'answer-review' + (outcome.isCorrect ? ' is-correct' : ' is-wrong')}
            key={match[1]}
          >
            {outcome.isCorrect ? (
              <>
                <Check size={14} aria-hidden="true" />
                <span className="visually-hidden">{t('答对')}</span>
              </>
            ) : (
              <>
                <CircleX size={14} aria-hidden="true" />
                <span className="visually-hidden">{t('答错，你的答案')}</span>
                <s>{originalAnswer(outcome)}</s>
                <i aria-hidden="true">→</i>
                <span className="visually-hidden">{t('正确答案')}</span>
              </>
            )}
            <strong>{outcome.expectedAnswer}</strong>
          </span>
        ) : (
          <span className="answer-review answer-review--missing" key={match[1]}>
            <CircleX size={14} aria-hidden="true" />
            {t('未提交')}
          </span>
        ),
      );
      cursor = offset + match[0].length;
    }
    nodes.push(segment.clozeText.slice(cursor));
    return nodes;
  }

  return (
    <div className="page-stack unit-review">
      <div className="practice-topline">
        <Link className="back-link" to="/materials">
          <ArrowLeft size={15} />
          {t('返回材料库')}
        </Link>
      </div>
      <header className="unit-review-head">
        <div>
          <h1>{session.exerciseVersion.title}</h1>
          <p>{t('本单元共 {0} 空，错 {1} 空。', undefined, [blanksTotal, wrongTotal])}</p>
        </div>
        <dl className="unit-review-stats">
          <div>
            <dt>{t('答对')}</dt>
            <dd>{blanksTotal - wrongTotal}</dd>
          </div>
          <div className="is-wrong">
            <dt>{t('答错')}</dt>
            <dd>{wrongTotal - emptyTotal - skippedTotal}</dd>
          </div>
          <div>
            <dt>{t('留空')}</dt>
            <dd>{emptyTotal}</dd>
          </div>
          {skippedTotal ? (
            <div>
              <dt>{t('已跳过', 'Skipped')}</dt>
              <dd>{skippedTotal}</dd>
            </div>
          ) : null}
          <div>
            <dt>{t('已订正')}</dt>
            <dd>
              {correctedCount}
              <small> / {wrongEntries.length}</small>
            </dd>
          </div>
        </dl>
      </header>

      <section className="unit-review-toolbar" aria-label={t('复盘音频')}>
        <button
          className={'audio-play-button' + (playing ? ' is-playing' : '')}
          onClick={togglePlayback}
          aria-label={playing ? t('暂停音频') : t('播放音频')}
          disabled={!mediaUrl}
        >
          {playing ? <Pause size={18} /> : <Play size={18} fill="currentColor" />}
        </button>
        <span className="unit-review-toolbar__now">
          {playingSegment
            ? t('第 {0} 句', undefined, [
                session.segments.findIndex((s) => s.id === playingSegment) + 1,
              ])
            : t('选择一句重听')}
        </span>
        <label className="unit-review-toolbar__speed">
          {t('速度')}
          <StudioSelect
            value={speed}
            onValueChange={(selectedValue) => setSpeed(Number(selectedValue))}
            aria-label={t('播放速度')}
          >
            {[0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3].map((rate) => (
              <StudioOption key={rate} value={rate}>
                {rate}×
              </StudioOption>
            ))}
          </StudioSelect>
        </label>
        {wrongTotal ? (
          <label className="unit-review-toolbar__filter">
            <input
              type="checkbox"
              checked={onlyWrong}
              onChange={(event) => setOnlyWrong(event.target.checked)}
            />
            {t('只看有错的句子')}
          </label>
        ) : null}
        <span className="unit-review-toolbar__keys">
          <Keyboard size={14} aria-hidden="true" />
          <kbd>{actionShortcuts('review.replay', shortcuts)}</kbd>
          {t(' 重听本句 ')}
          <kbd>{actionShortcuts('review.playToggle', shortcuts)}</kbd>
          {t(' 播放 / 暂停 ')}
          <kbd>Enter</kbd>
          {t(' 下一个订正')}
        </span>
      </section>
      {audioError ? <div className="inline-error">{t(audioError)}</div> : null}
      {analysisState === 'partial' ? (
        <div className="correction-analysis-warning">
          {t('部分错误分类详情暂不可用，仍可填写并保存订正。')}
        </div>
      ) : null}
      <audio
        ref={audioRef}
        className="visually-hidden"
        src={mediaUrl}
        onTimeUpdate={(event) => {
          if (range.current && event.currentTarget.currentTime >= range.current.end)
            event.currentTarget.pause();
        }}
        onPause={() => setPlaying(false)}
        onPlay={() => setPlaying(true)}
      />

      <section className="unit-review-list" aria-label={t('本单元复盘')}>
        {visibleSegments.map((segment) => {
          const index = session.segments.indexOf(segment);
          const attempt = attemptBySegment.get(segment.id);
          const wrong = wrongEntries.filter((entry) => entry.segment.id === segment.id);
          const correct = attempt?.outcomes.filter((outcome) => outcome.isCorrect) ?? [];
          return (
            <article
              key={segment.id}
              className={
                'unit-review-sentence' +
                (wrong.length ? ' has-errors' : '') +
                (playingSegment === segment.id && playing ? ' is-listening' : '') +
                (focusedSegment === segment.id ? ' is-focused' : '')
              }
            >
              <div className="unit-review-sentence__bar">
                <span>{t('第 {0} 句', undefined, [index + 1])}</span>
                {attempt ? (
                  <strong className="unit-review-sentence__score">
                    {attempt.wrongBlankCount
                      ? t('本句错 {0} 空', undefined, [attempt.wrongBlankCount])
                      : t('全部答对')}
                  </strong>
                ) : (
                  <strong className="unit-review-sentence__score">{t('未提交')}</strong>
                )}
                <button
                  className="button button--quiet unit-review-sentence__replay"
                  disabled={!mediaUrl || !playbackRange(segment)}
                  onClick={() => playSegment(segment.id)}
                  aria-label={t('重听第 {0} 句', undefined, [index + 1])}
                >
                  <RotateCcw size={14} />
                  {t('重听')}
                  <span>
                    {formatDuration(segment.timeStartMs ?? 0)}–
                    {formatDuration(segment.timeEndMs ?? 0)}
                  </span>
                </button>
              </div>
              <p className="dictation-text unit-review-sentence__text">
                {renderSentence(segment, attempt)}
              </p>
              {wrong.length ? (
                <div className="correction-area">
                  {wrong.map(({ outcome }) => {
                    const draft = drafts[outcome.blankId];
                    const detail = errorsByBlank[outcome.blankId];
                    const formTags = draft?.formTags ?? [];
                    const causeTags = draft?.causeTags ?? [];
                    const number = blankNumbers.get(outcome.blankId);
                    return (
                      <div className="correction-row" key={outcome.blankId}>
                        <div className="correction-row__head">
                          <span className="correction-row__number">
                            {t('第 {0} 空', undefined, [number])}
                          </span>
                          <span className="correction-row__original">
                            {t('你的答案 ')}
                            <s>{originalAnswer(outcome)}</s>
                          </span>
                          <span>
                            {t('正确 ')}
                            <strong>{outcome.expectedAnswer}</strong>
                          </span>
                          <button
                            className="icon-button correction-row__favorite"
                            aria-pressed={favoriteIds.has(outcome.blankId)}
                            aria-label={
                              favoriteIds.has(outcome.blankId)
                                ? t('已收藏 {0}', undefined, [outcome.expectedAnswer])
                                : t('收藏 {0}', undefined, [outcome.expectedAnswer])
                            }
                            data-tooltip={t('收藏表达，加入复习')}
                            disabled={
                              favoriteIds.has(outcome.blankId) || favoriteBusy.has(outcome.blankId)
                            }
                            onClick={() => void favorite(outcome.blankId)}
                          >
                            <Star
                              size={15}
                              fill={favoriteIds.has(outcome.blankId) ? 'currentColor' : 'none'}
                            />
                          </button>
                        </div>
                        <input
                          ref={(element) => {
                            inputs.current[outcome.blankId] = element;
                          }}
                          className="correction-row__input"
                          value={draft?.answer ?? ''}
                          onChange={(event) =>
                            updateDraft(outcome.blankId, { answer: event.target.value })
                          }
                          onFocus={() => {
                            focusedSegmentRef.current = segment.id;
                            setFocusedSegment(segment.id);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                              event.preventDefault();
                              focusNextCorrection(outcome.blankId);
                            }
                          }}
                          placeholder={t('填写订正内容')}
                          aria-label={t('订正第 {0} 空', undefined, [number])}
                          autoComplete="off"
                          autoCorrect="off"
                          spellCheck={false}
                          lang="en"
                        />
                        <details className="correction-row__classify">
                          <StudioSummary>
                            <span className="correction-row__label">{t('错误形式')}</span>
                            {analysisState === 'loading' ? (
                              <em className="is-empty">{t('分析中…')}</em>
                            ) : formTags.length ? (
                              formTags.map((tag) => <em key={tag}>{t(labelName(tag))}</em>)
                            ) : (
                              <em className="is-empty">{t('未分类')}</em>
                            )}
                            {causeTags.length ? (
                              <>
                                <span className="correction-row__label">{t('原因')}</span>
                                {causeTags.map((tag) => (
                                  <em key={tag}>{t(labelName(tag))}</em>
                                ))}
                              </>
                            ) : null}
                            <span className="correction-row__adjust">{t('调整分类')}</span>
                          </StudioSummary>
                          <div className="correction-row__tags">
                            <TagEditor
                              title={t('错误形式')}
                              options={formLabels}
                              selected={formTags}
                              disabled={analysisState === 'loading' || !detail}
                              onChange={(next) => updateDraft(outcome.blankId, { formTags: next })}
                            />
                            <TagEditor
                              title={t('学习原因（可选）')}
                              options={causeLabels}
                              selected={causeTags}
                              disabled={analysisState === 'loading' || !detail}
                              onChange={(next) => updateDraft(outcome.blankId, { causeTags: next })}
                            />
                          </div>
                        </details>
                        {formTags[0] ? (
                          <p className="correction-row__hint">{t(formExplanations[formTags[0]])}</p>
                        ) : null}
                        {favoriteErrors[outcome.blankId] ? (
                          <small className="inline-error">
                            {t(favoriteErrors[outcome.blankId]!)}
                          </small>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}
              {correct.length ? (
                <div className="learning-outcome-list">
                  {correct.map((outcome) => {
                    const saved = favoriteIds.has(outcome.blankId);
                    return (
                      <div className="learning-outcome-row" key={outcome.blankId}>
                        <span className="learning-outcome-copy">
                          <strong>{outcome.expectedAnswer}</strong>
                          <small>{t('本次答对')}</small>
                        </span>
                        <button
                          className="button button--outline button--small"
                          aria-pressed={saved}
                          disabled={saved || favoriteBusy.has(outcome.blankId)}
                          onClick={() => void favorite(outcome.blankId)}
                        >
                          {saved ? <Check size={14} /> : <Star size={14} />}
                          {saved
                            ? t('已收藏')
                            : favoriteBusy.has(outcome.blankId)
                              ? t('保存中…')
                              : t('收藏表达')}
                        </button>
                        {favoriteErrors[outcome.blankId] ? (
                          <small className="inline-error">
                            {t(favoriteErrors[outcome.blankId]!)}
                          </small>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </article>
          );
        })}
      </section>

      <div className="unit-review-footer">
        <div>
          <strong>
            {wrongEntries.length
              ? t('已订正 {0} / {1} 空', undefined, [correctedCount, wrongEntries.length])
              : t('本单元全部答对')}
          </strong>
          {message ? (
            <p
              className={message.tone === 'error' ? 'inline-error' : 'correction-message'}
              role="status"
            >
              {t(message.text)}
            </p>
          ) : (
            <p>
              {dirtyAttemptIds.length
                ? t('有未保存的订正。首次答案与判分保持不变。')
                : t('订正单独记录，不改变首次作答和错空数。')}
            </p>
          )}
        </div>
        <div className="unit-review-footer__actions">
          {wrongEntries.length ? (
            <button
              ref={saveRef}
              className="button button--outline"
              disabled={saving || !dirtyAttemptIds.length}
              onClick={() => void saveCorrections()}
            >
              <Check size={15} />
              {saving ? t('保存中…') : t('保存订正')}
            </button>
          ) : null}
          <button
            className="button button--primary"
            disabled={saving}
            onClick={() => void finish()}
          >
            {t('完成本轮')}
            <ArrowRight size={15} />
          </button>
        </div>
      </div>
    </div>
  );
}
