import { confirmAction } from '../platform/confirm';
import {
  ArrowDown,
  ArrowUpRight,
  CircleAlert,
  Check,
  ChevronDown,
  ChevronUp,
  Headphones,
  Layers3,
  Pause,
  Play,
  Search,
  Sparkles,
  Star,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { AnalysisLabel, ErrorFormTag, LearningCauseTag } from '@listening/contracts';
import { useApi } from '../api/context';
import { DerivedRebuildNotice, EmptyState, ErrorState, LoadingState } from '../components/feedback';
import { PageHeading } from '../components/page-heading';
import { TtsPlaybackButton } from '../components/tts-actions';
import { StudioAudio } from '../components/studio-audio';
import { causeLabels, formLabels, labelName, TagEditor } from '../components/analysis-tags';
import { formatDate, formatDuration } from '../lib/format';
import { playbackRange } from '../lib/playback-range';
import { errorContextExcerpt } from '../lib/error-context-excerpt';
import { derivedRebuildProgress, isDerivedRebuilding } from '../api/http-api';
import type { DerivedRebuildProgress } from '@listening/contracts';
import { useDerivedRebuildRefresh } from '../lib/use-derived-rebuild-refresh';
import { useCopy, useLanguage } from '../i18n/context';
import type { Locale, Message } from '../i18n/messages';
import './errors.css';

const initialEvidenceCount = 20;

function groupLabel(group: { kind: string; key: string; label: string }, t?: Message) {
  if (group.kind === 'lexical_item') return group.label;
  const label = labelName(group.key);
  return t ? t(label) : label;
}

function formatObservedDate(value: string, locale: Locale) {
  const sameYear = new Date(value).getFullYear() === new Date().getFullYear();
  return formatDate(value, sameYear ? {} : { year: 'numeric' }, locale);
}

export function ErrorsPage() {
  const api = useApi();
  const { t, locale } = useLanguage();
  const [groups, setGroups] = useState<import('@listening/contracts').ErrorGroup[]>([]);
  const [errors, setErrors] = useState<import('@listening/contracts').ErrorDetail[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [rebuildMessage, setRebuildMessage] = useState<string | null>(null);
  const [rebuildProgress, setRebuildProgress] = useState<DerivedRebuildProgress>();
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'lexical_item' | 'error_form' | 'learning_cause'>(
    'all',
  );
  const [query, setQuery] = useState('');
  const [openObservation, setOpenObservation] = useState('');
  const [showAllEvidence, setShowAllEvidence] = useState(false);
  const [onlyPendingCauses, setOnlyPendingCauses] = useState(false);

  async function load() {
    setLoading(true);
    setError('');
    try {
      const [nextGroups, nextErrors] = await Promise.all([api.listErrorGroups(), api.listErrors()]);
      setGroups(nextGroups);
      setErrors(nextErrors);
      setRebuildMessage(null);
      setRebuildProgress(undefined);
    } catch (reason) {
      if (isDerivedRebuilding(reason)) {
        setGroups([]);
        setErrors([]);
        setError('');
        setRebuildMessage(reason.message);
        setRebuildProgress(derivedRebuildProgress(reason));
      } else {
        setRebuildMessage(null);
        setRebuildProgress(undefined);
        setError(reason instanceof Error ? reason.message : '错词记录暂时无法加载');
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);
  useDerivedRebuildRefresh(load, rebuildMessage !== null, loading);

  const visibleGroups = useMemo(
    () =>
      groups.filter(
        (group) =>
          (filter === 'all' || group.kind === filter) &&
          (!query ||
            (groupLabel(group, t) + ' ' + groupLabel(group) + ' ' + group.label + ' ' + group.key)
              .toLowerCase()
              .includes(query.toLowerCase())),
      ),
    [groups, filter, query, t],
  );
  const selected = groups.find((group) => group.id === selectedGroup);
  const selectedErrors = selected
    ? errors.filter((item) => selected.observationIds.includes(item.observation.id))
    : errors;
  const causePendingErrors = selectedErrors.filter(
    (item) => !item.analysis?.causeLabels.some((label) => label.status === 'confirmed'),
  );
  const filteredErrors = onlyPendingCauses ? causePendingErrors : selectedErrors;
  const visibleErrors = showAllEvidence
    ? filteredErrors
    : filteredErrors.slice(0, initialEvidenceCount);

  async function saveAnalysis(
    observationId: string,
    formTags: ErrorFormTag[],
    causes: LearningCauseTag[],
    lexicalKey: string | null,
  ) {
    const entry = errors.find((item) => item.observation.id === observationId);
    if (!entry) return;
    const version = entry.analysis?.version || 0;
    const formLabels: AnalysisLabel<ErrorFormTag>[] = formTags.map((tag) => ({
      tag,
      source: 'user',
      status: 'confirmed',
      confidence: 1,
      evidence: ['用户在归纳页确认'],
    }));
    const causeLabelsTyped: AnalysisLabel<LearningCauseTag>[] = causes.map((tag) => ({
      tag,
      source: 'user',
      status: 'confirmed',
      confidence: 1,
      evidence: ['用户在归纳页确认'],
    }));
    try {
      await api.updateErrorAnalysis(observationId, {
        expectedVersion: version,
        lexicalKey,
        formLabels,
        causeLabels: causeLabelsTyped,
      });
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '归纳标签保存失败');
    }
  }

  return (
    <div className="page-stack errors-page">
      <PageHeading
        title={t('错词归纳')}
        description={t('把听错的形式、学习原因和后续表现放在同一条历史里。')}
        actions={<LinkToReview />}
      />
      {rebuildMessage ? (
        <DerivedRebuildNotice message={rebuildMessage} progress={rebuildProgress} />
      ) : null}
      {error ? <ErrorState message={t(error)} onRetry={() => void load()} /> : null}
      {loading ? <LoadingState label={t('正在归集词条与错误形式')} /> : null}
      {!loading && !rebuildMessage && !groups.length ? (
        <EmptyState
          icon={Sparkles}
          title={t('完成第一次听写后，这里会出现归纳')}
          description={t('系统会保留原始答案，识别可能的错误形式；学习原因由你在提交后确认。')}
        />
      ) : null}

      {!loading && !rebuildMessage && groups.length ? (
        <div className="error-workspace">
          <section className="error-groups-panel">
            <div className="error-tools">
              <div className="search-field search-field--small">
                <Search size={15} />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t('搜索词条或错误标签')}
                  aria-label={t('搜索错词归纳')}
                />
              </div>
              <div className="segmented-control" role="tablist" aria-label={t('筛选归纳类型')}>
                {[
                  ['all', '全部'],
                  ['lexical_item', '词条'],
                  ['error_form', '形式'],
                  ['learning_cause', '原因'],
                ].map(([value, label]) => (
                  <button
                    key={value}
                    role="tab"
                    aria-selected={filter === value}
                    className={filter === value ? 'is-active' : ''}
                    onClick={() => setFilter(value as typeof filter)}
                  >
                    {t(label)}
                  </button>
                ))}
              </div>
            </div>
            <div className="error-group-list">
              {visibleGroups.map((group) => {
                const active = group.id === selectedGroup;
                const improvement = group.independentSuccessCount;
                return (
                  <button
                    className={'error-group-row' + (active ? ' error-group-row--active' : '')}
                    key={group.id}
                    onClick={() => setSelectedGroup(active ? null : group.id)}
                  >
                    <span className={'error-group-icon error-group-icon--' + group.kind}>
                      {group.kind === 'lexical_item' ? <Tag size={17} /> : <Layers3 size={17} />}
                    </span>
                    <span className="error-group-main">
                      <strong>{groupLabel(group, t)}</strong>
                      <small>
                        {t('{0} 个语境 · ', undefined, [group.distinctContextCount])}
                        {group.statusCoverage === 'unknown'
                          ? t('机会范围未知')
                          : group.statusCoverage === 'partial'
                            ? t('部分统计')
                            : t('历史覆盖完整')}
                      </small>
                    </span>
                    <span className="error-group-totals">
                      <b>{group.occurrenceCount}</b>
                      <small>{t('错')}</small>
                      {improvement ? (
                        <em>
                          <ArrowUpRight size={12} />
                          {improvement}
                        </em>
                      ) : null}
                    </span>
                    {active ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                  </button>
                );
              })}
              {!visibleGroups.length ? (
                <div className="quiet-empty">{t('当前筛选没有归纳项目。')}</div>
              ) : null}
            </div>
          </section>

          <section className="error-evidence-panel">
            {selected ? (
              <>
                <div className="evidence-head">
                  <div>
                    <h2>{groupLabel(selected, t)}</h2>
                    <p>
                      {selected.firstObservedAt
                        ? formatDate(selected.firstObservedAt, undefined, locale)
                        : t('日期未知')}{' '}
                      —{' '}
                      {selected.lastObservedAt
                        ? formatDate(selected.lastObservedAt, undefined, locale)
                        : t('最近记录未知')}
                    </p>
                    {selected.kind === 'lexical_item' ? (
                      <TtsPlaybackButton
                        key={selected.id}
                        label={t('朗读', 'Read aloud')}
                        request={(signal) => api.speakText({ text: selected.label }, signal)}
                      />
                    ) : null}
                  </div>
                  <span className="evidence-count">
                    {selected.occurrenceCount}
                    <small>{t(' 次错空')}</small>
                  </span>
                </div>
                <PendingCauseFilter
                  active={onlyPendingCauses}
                  count={causePendingErrors.length}
                  total={selectedErrors.length}
                  onChange={setOnlyPendingCauses}
                />
                <div className="evidence-summary">
                  <span>
                    {t('涉及 {0} 个不同语境', undefined, [selected.distinctContextCount])}
                  </span>
                  <span>
                    {t('{0} 次后续独立答对', undefined, [selected.independentSuccessCount])}
                  </span>
                  {selected.correctionIds.length ? (
                    <span>
                      {t('{0} 次订正（不计掌握）', undefined, [selected.correctionIds.length])}
                    </span>
                  ) : null}
                </div>
                <div className="evidence-list">
                  {visibleErrors.map((entry) => (
                    <ErrorObservationCard
                      key={entry.observation.id}
                      entry={entry}
                      expanded={openObservation === entry.observation.id}
                      onToggle={() =>
                        setOpenObservation(
                          openObservation === entry.observation.id ? '' : entry.observation.id,
                        )
                      }
                      onSave={saveAnalysis}
                      onRefresh={load}
                    />
                  ))}
                  {!visibleErrors.length ? (
                    <div className="quiet-empty">
                      {onlyPendingCauses
                        ? t('该分组没有待确认原因的记录。')
                        : t('该分组的详细语境暂时没有返回记录。')}
                    </div>
                  ) : null}
                </div>
                {filteredErrors.length > initialEvidenceCount ? (
                  <div className="evidence-more">
                    <button
                      className="button button--outline button--small"
                      onClick={() => setShowAllEvidence(!showAllEvidence)}
                    >
                      {showAllEvidence
                        ? t('收起，只看最近 {0} 条', 'Show only the latest {0}', [
                            initialEvidenceCount,
                          ])
                        : t('显示全部 {0} 条记录', 'Show all {0} records', [filteredErrors.length])}
                    </button>
                  </div>
                ) : null}
              </>
            ) : (
              <>
                <div className="evidence-head">
                  <div>
                    <h2>{t('所有错误记录')}</h2>
                    <p>{t('每条错空都保留答案、原句和材料时间范围。')}</p>
                  </div>
                  <span className="evidence-count">
                    {errors.length}
                    <small>{t(' 条记录')}</small>
                  </span>
                </div>
                <PendingCauseFilter
                  active={onlyPendingCauses}
                  count={causePendingErrors.length}
                  total={selectedErrors.length}
                  onChange={setOnlyPendingCauses}
                />
                <div className="evidence-list">
                  {visibleErrors.map((entry) => (
                    <ErrorObservationCard
                      key={entry.observation.id}
                      entry={entry}
                      expanded={openObservation === entry.observation.id}
                      onToggle={() =>
                        setOpenObservation(
                          openObservation === entry.observation.id ? '' : entry.observation.id,
                        )
                      }
                      onSave={saveAnalysis}
                      onRefresh={load}
                    />
                  ))}
                </div>
                {filteredErrors.length > initialEvidenceCount ? (
                  <div className="evidence-more">
                    <button
                      className="button button--outline button--small"
                      onClick={() => setShowAllEvidence(!showAllEvidence)}
                    >
                      {showAllEvidence
                        ? t('收起，只看最近 {0} 条', 'Show only the latest {0}', [
                            initialEvidenceCount,
                          ])
                        : t('显示全部 {0} 条记录', 'Show all {0} records', [filteredErrors.length])}
                    </button>
                  </div>
                ) : null}
              </>
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
}

function PendingCauseFilter({
  active,
  count,
  total,
  onChange,
}: {
  active: boolean;
  count: number;
  total: number;
  onChange: (active: boolean) => void;
}) {
  const t = useCopy();
  return (
    <div className="pending-cause-filter">
      <button
        className={'button button--outline button--small' + (active ? ' is-active' : '')}
        type="button"
        aria-pressed={active}
        onClick={() => onChange(!active)}
      >
        <CircleAlert size={14} />
        {active ? t('显示全部原因') : t('仅看待确认原因')}
        <span>{active ? total : count}</span>
      </button>
    </div>
  );
}

function ErrorObservationCard({
  entry,
  expanded,
  onToggle,
  onSave,
  onRefresh,
}: {
  entry: import('@listening/contracts').ErrorDetail;
  expanded: boolean;
  onToggle: () => void;
  onSave: (
    id: string,
    formTags: ErrorFormTag[],
    causes: LearningCauseTag[],
    lexicalKey: string | null,
  ) => Promise<void>;
  onRefresh: () => Promise<void>;
}) {
  const api = useApi();
  const { t, locale } = useLanguage();
  const { observation, analysis, learningItem } = entry;
  const excerpt = errorContextExcerpt(
    observation.context.segmentText,
    observation.context.blankStartOffset,
    observation.context.blankEndOffset,
    observation.canonicalAnswer,
  );
  const [formTags, setFormTags] = useState<ErrorFormTag[]>(
    analysis?.formLabels.filter((label) => label.status !== 'rejected').map((label) => label.tag) ||
      [],
  );
  const [causes, setCauses] = useState<LearningCauseTag[]>(
    analysis?.causeLabels
      .filter((label) => label.status === 'confirmed')
      .map((label) => label.tag) || [],
  );
  const [lexicalKey, setLexicalKey] = useState(analysis?.lexicalKey || learningItem.lexicalKey);
  const [saving, setSaving] = useState(false);
  const [audio, setAudio] = useState<{ url: string; start: number; end: number } | null>(null);
  const [audioError, setAudioError] = useState('');
  const [invalidating, setInvalidating] = useState(false);
  const [invalidateError, setInvalidateError] = useState('');
  const [learningItemSaving, setLearningItemSaving] = useState(false);
  const [learningItemError, setLearningItemError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const audioRef = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    setFormTags(
      analysis?.formLabels
        .filter((label) => label.status !== 'rejected')
        .map((label) => label.tag) || [],
    );
    setCauses(
      analysis?.causeLabels
        .filter((label) => label.status === 'confirmed')
        .map((label) => label.tag) || [],
    );
    setLexicalKey(analysis?.lexicalKey || learningItem.lexicalKey);
  }, [analysis?.id, learningItem.lexicalKey]);

  async function deleteObservation() {
    if (deleting) return;
    const confirmed = await confirmAction(
      '从错词记录中删除这一条？首次作答和判分会保留；这条记录会从历史归纳与复习队列中移除。',
    );
    if (!confirmed) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await api.deleteError(observation.id);
      await onRefresh();
    } catch (reason) {
      setDeleteError(reason instanceof Error ? reason.message : '删除错词记录失败');
    } finally {
      setDeleting(false);
    }
  }

  async function playEvidence() {
    setAudioError('');
    try {
      const material = await api.getMaterial(observation.context.materialId);
      if (!material.material.mediaId) throw new Error('这份材料没有可播放的音频。');
      const range = playbackRange(observation.context);
      const start = range?.startMs ?? (observation.context.timeStartMs || 0);
      const end = range?.endMs ?? start + 7000;
      setAudio({
        url: api.getMediaUrl(material.material.mediaId),
        start: start / 1000,
        end: end / 1000,
      });
      window.setTimeout(() => {
        const element = audioRef.current;
        if (!element) return;
        element.currentTime = start / 1000;
        void element.play().catch(() => setAudioError('浏览器无法播放这段音频。'));
      }, 40);
    } catch (reason) {
      setAudioError(reason instanceof Error ? reason.message : '无法打开音频证据');
    }
  }

  async function invalidateFaultyMaterialAttempt() {
    if (!observation.attemptId || observation.invalidatedAt || invalidating) return;
    const confirmed = await confirmAction(
      '确认这份材料的原文、分段或时间定位有误？这会排除本次听写关联的错误记录，不会删除原始作答。',
    );
    if (!confirmed) return;
    setInvalidating(true);
    setInvalidateError('');
    try {
      await api.invalidateAttempt(observation.attemptId, '用户确认材料原文、分段或时间定位有误');
      await onRefresh();
    } catch (reason) {
      setInvalidateError(reason instanceof Error ? reason.message : '排除本次记录失败');
    } finally {
      setInvalidating(false);
    }
  }

  async function updateLearningItem(patch: { favorite?: boolean; paused?: boolean }) {
    if (learningItemSaving) return;
    setLearningItemSaving(true);
    setLearningItemError('');
    try {
      await api.updateLearningItem(learningItem.id, {
        expectedVersion: learningItem.version,
        ...patch,
      });
      await onRefresh();
    } catch (reason) {
      setLearningItemError(reason instanceof Error ? reason.message : '学习项目状态保存失败');
    } finally {
      setLearningItemSaving(false);
    }
  }

  return (
    <article className="observation-card">
      <button className="observation-summary" onClick={onToggle}>
        <span className="observation-date">
          {formatObservedDate(observation.observedAt, locale)}
          <small>{observation.source === 'dictation' ? t('听写') : t('复习')}</small>
        </span>
        <span className="observation-copy">
          <strong>
            <span className="answer-wrong">
              {observation.responseState === 'skipped'
                ? t('已跳过', 'Skipped')
                : observation.rawAnswer || t('留空')}
            </span>
            <span className="answer-arrow">→</span>
            <span>{observation.canonicalAnswer}</span>
          </strong>
          <small
            className="observation-context-excerpt"
            data-tooltip={observation.context.segmentText}
            aria-label={t('目标词语境：{0}{1}{2}', undefined, [
              excerpt.before,
              excerpt.target,
              excerpt.after,
            ])}
          >
            {excerpt.hasLeadingEllipsis ? '…' : null}
            {excerpt.before}
            <mark>{excerpt.target}</mark>
            {excerpt.after}
            {excerpt.hasTrailingEllipsis ? '…' : null}
          </small>
        </span>
        <span className="observation-tags">
          {analysis?.formLabels
            .filter((label) => label.status === 'confirmed')
            .slice(0, 2)
            .map((label) => <i key={label.tag}>{t(labelName(label.tag))}</i>) || null}
          {!analysis?.causeLabels.some((label) => label.status === 'confirmed') ? (
            <em>{t('原因待确认')}</em>
          ) : null}
        </span>
        {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
      </button>
      {expanded ? (
        <div className="observation-details">
          <p className="observation-context">“{observation.context.segmentText}”</p>
          <div className="observation-evidence-meta">
            <span>
              {t('发生于 {0}', undefined, [
                formatDate(observation.observedAt, { year: 'numeric' }, locale),
              ])}
            </span>
            <span>{t('片段 {0}', undefined, [observation.context.segmentId.slice(0, 8)])}</span>
            <span>
              {observation.context.timeStartMs == null
                ? t('未定位')
                : formatDuration(observation.context.timeStartMs)}
            </span>
          </div>
          <div className="analysis-edit-grid">
            <TagEditor
              title={t('错误形式')}
              options={formLabels}
              selected={formTags}
              onChange={setFormTags}
            />
            <TagEditor
              title={t('学习原因')}
              options={causeLabels}
              selected={causes}
              onChange={setCauses}
            />
          </div>
          <label className="field-label lexical-edit">
            {t('归纳词条')}
            <input value={lexicalKey} onChange={(event) => setLexicalKey(event.target.value)} />
          </label>
          {learningItem.archivedAt ? (
            <div className="learning-item-archived">{t('该词条已归档。')}</div>
          ) : (
            <div className="learning-item-actions">
              <button
                className="button button--outline button--small"
                aria-pressed={learningItem.favorite}
                disabled={learningItemSaving}
                onClick={() => void updateLearningItem({ favorite: !learningItem.favorite })}
              >
                <Star size={14} fill={learningItem.favorite ? 'currentColor' : 'none'} />
                {learningItem.favorite ? t('取消收藏') : t('收藏并加入复习')}
              </button>
              <button
                className="button button--outline button--small"
                aria-pressed={learningItem.paused}
                disabled={learningItemSaving}
                onClick={() => void updateLearningItem({ paused: !learningItem.paused })}
              >
                {learningItem.paused ? <Play size={14} /> : <Pause size={14} />}
                {learningItem.paused ? t('恢复复习') : t('暂停复习')}
              </button>
            </div>
          )}
          {learningItemError ? <div className="inline-error">{t(learningItemError)}</div> : null}
          {deleteError ? <div className="inline-error">{t(deleteError)}</div> : null}
          <div className="observation-actions">
            <button
              className="button button--outline button--small"
              onClick={() => void playEvidence()}
            >
              <Headphones size={15} />
              {t('回听原句')}
            </button>
            <button
              className="button button--primary button--small"
              disabled={saving}
              onClick={async () => {
                setSaving(true);
                await onSave(observation.id, formTags, causes, lexicalKey);
                setSaving(false);
              }}
            >
              {saving ? (
                t('保存中…')
              ) : (
                <>
                  <Check size={14} />
                  {t('保存归纳')}
                </>
              )}
            </button>
            <button
              className="button button--danger button--small"
              disabled={deleting}
              onClick={() => void deleteObservation()}
            >
              <Trash2 size={14} />
              {deleting ? t('正在删除…') : t('删除错词记录')}
            </button>
            {observation.attemptId && !observation.invalidatedAt ? (
              <button
                className="button button--danger button--small"
                disabled={invalidating}
                onClick={() => void invalidateFaultyMaterialAttempt()}
              >
                <X size={14} />
                {invalidating ? t('正在排除…') : t('材料有误，排除本次记录')}
              </button>
            ) : null}
          </div>
          {invalidateError ? <div className="inline-error">{t(invalidateError)}</div> : null}
          {audio ? (
            <StudioAudio
              ref={audioRef}
              src={audio.url}
              onTimeUpdate={(event) => {
                if (event.currentTarget.currentTime >= audio.end) event.currentTarget.pause();
              }}
            />
          ) : null}
          {audioError ? <div className="inline-error">{t(audioError)}</div> : null}
        </div>
      ) : null}
    </article>
  );
}

function LinkToReview() {
  const t = useCopy();
  return (
    <Link className="button button--outline" to="/reviews">
      <Headphones size={15} />
      {t('回听复习')}
    </Link>
  );
}
