import { StudioSummary } from '../components/studio-summary';
import type { MaterialDetail, TaskSummary } from '@listening/contracts';
import { clozeStageIssues } from '@listening/contracts';
import {
  ArrowLeft,
  Check,
  Clock3,
  FileAudio2,
  LoaderCircle,
  Pencil,
  Play,
  SquarePen,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useApi } from '../api/context';
import type { ExerciseDetailView } from '../api/types';
import { AudioRegionEditor } from '../components/audio-region-editor';
import { ExerciseReviewDialog } from '../components/exercise-review-dialog';
import { ErrorState, LoadingState } from '../components/feedback';
import { MaterialDeleteButton } from '../components/material-delete-button';
import { MaterialWorkbench } from '../components/material-workbench';
import {
  MaterialWorkflowNavigation,
  type MaterialWorkflowStage,
} from '../components/material-workflow-navigation';
import { SubtitleExportButton } from '../components/subtitle-export';
import { SegmentTranslations } from '../components/segment-translations';
import { MaterialAudioActions } from '../components/tts-actions';
import { formatDate, formatDuration } from '../lib/format';
import { transcriptReviewSummary } from '../lib/transcript-review';
import { useLanguage } from '../i18n/context';
import './materials-processing.css';

import { MaterialExerciseList } from './material-exercise-list';
import { MaterialDetailsDialog } from './material-details-dialog';
import { usePageCrumb } from '../components/shell-outlet';
export function MaterialPage() {
  const api = useApi();
  const { locale, t } = useLanguage();
  const navigate = useNavigate();
  const { materialId = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedStage = searchParams.get('step');
  const searchKey = searchParams.toString();
  const currentMaterialIdRef = useRef(materialId);
  currentMaterialIdRef.current = materialId;
  const audioInput = useRef<HTMLInputElement>(null);
  const [detail, setDetail] = useState<MaterialDetail | null>(null);
  usePageCrumb(detail?.material.id === materialId ? detail.material.title : undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [audioBusy, setAudioBusy] = useState(false);
  const [editingDetails, setEditingDetails] = useState(false);
  const [reviewExerciseId, setReviewExerciseId] = useState<string | null>(null);
  const [selectedExercise, setSelectedExercise] = useState<ExerciseDetailView | null>(null);
  const [selectedSource, setSelectedSource] = useState<MaterialDetail | null>(null);
  const [selectionError, setSelectionError] = useState('');
  const [publicationNotice, setPublicationNotice] = useState('');
  const [showAllVersions, setShowAllVersions] = useState(false);
  const noopTask = useCallback(() => {}, []);

  async function load() {
    setLoading(true);
    setError('');
    try {
      const next = await api.getMaterial(materialId);
      if (currentMaterialIdRef.current !== materialId) return;
      setDetail(next);
    } catch (reason) {
      if (currentMaterialIdRef.current === materialId)
        setError(reason instanceof Error ? reason.message : '材料详情暂时无法加载');
    } finally {
      if (currentMaterialIdRef.current === materialId) setLoading(false);
    }
  }
  useEffect(() => {
    void load();
  }, [materialId]);

  const exerciseVersions = useMemo(
    () =>
      detail?.exercises.flatMap((entry) =>
        entry.versions.map((version) => ({ version, exercise: entry.exercise })),
      ) ?? [],
    [detail],
  );
  const availableVersions = useMemo(
    () =>
      exerciseVersions
        .filter(({ version }) => version.status !== 'archived')
        .sort(
          (left, right) =>
            right.version.createdAt.localeCompare(left.version.createdAt) ||
            right.version.versionNumber - left.version.versionNumber,
        ),
    [exerciseVersions],
  );
  const selectedVersion =
    availableVersions.find(({ version }) => version.id === searchParams.get('exercise'))?.version ??
    availableVersions.find(({ version }) => version.materialRevisionId === detail?.revision?.id)
      ?.version ??
    availableVersions[0]?.version;
  const practiceVersion = availableVersions.find(
    ({ version }) => version.status === 'ready',
  )?.version;

  useEffect(() => {
    setSelectedExercise(null);
    setSelectedSource(null);
    setSelectionError('');
    if (!selectedVersion) return;
    let cancelled = false;
    void Promise.all([
      api.getExercise(selectedVersion.id),
      api.getMaterial(materialId, selectedVersion.materialRevisionId),
    ])
      .then(([exercise, source]) => {
        if (!cancelled) {
          setSelectedExercise(exercise);
          setSelectedSource(source);
        }
      })
      .catch((reason) => {
        if (!cancelled)
          setSelectionError(reason instanceof Error ? reason.message : '无法读取待生成材料');
      });
    return () => {
      cancelled = true;
    };
  }, [api, materialId, selectedVersion?.id, selectedVersion?.version]);

  async function refreshAfterReview(exerciseId: string) {
    const next = await api.getMaterial(materialId);
    setDetail(next);
    setSearchParams(
      (current) => {
        const params = new URLSearchParams(current);
        params.set('exercise', exerciseId);
        return params;
      },
      { replace: true },
    );
    setPublicationNotice('微调已保存，可继续检查并生成学习材料。');
  }

  const overviewSource = searchParams.has('exercise') ? selectedSource : detail;
  const overviewSourceMatches =
    !searchParams.has('exercise') ||
    overviewSource?.revision?.id === selectedVersion?.materialRevisionId;
  const overviewConfirmed = Boolean(
    overviewSource &&
    overviewSourceMatches &&
    !clozeStageIssues(overviewSource.material, overviewSource.revision, overviewSource.segments)
      .length,
  );
  const matchingOverviewVersions = availableVersions.filter(
    ({ version }) => version.materialRevisionId === overviewSource?.revision?.id,
  );
  const preparingAudio = Boolean(
    detail && !detail.material.mediaId && (!requestedStage || requestedStage === 'overview'),
  );

  useEffect(() => {
    if (preparingAudio) return;
    if (!detail || (searchParams.has('exercise') && (!selectedSource || !overviewSourceMatches)))
      return;
    const source = overviewSource!;
    const targetStage: MaterialWorkflowStage =
      requestedStage === 'transcript' || !overviewConfirmed
        ? 'transcript'
        : requestedStage === 'cloze' || !matchingOverviewVersions.length
          ? 'cloze'
          : 'overview';
    const params = new URLSearchParams(searchKey);
    params.set('step', targetStage);
    if (source.revision) params.set('revision', source.revision.id);
    if (!searchParams.has('exercise')) {
      if (matchingOverviewVersions[0])
        params.set('exercise', matchingOverviewVersions[0].version.id);
      else params.delete('exercise');
    }
    if (targetStage === 'overview') {
      if (requestedStage !== 'overview') setSearchParams(params, { replace: true });
      return;
    }
    navigate('/materials/' + materialId + '/edit?' + params.toString(), { replace: true });
  }, [
    detail,
    selectedSource,
    overviewSourceMatches,
    overviewConfirmed,
    overviewSource,
    preparingAudio,
    materialId,
    navigate,
    requestedStage,
    searchKey,
    setSearchParams,
  ]);

  const handleMaterialTaskSettled = useCallback(
    async (task: TaskSummary) => {
      if (!['succeeded', 'needs_review'].includes(task.status)) return;
      try {
        const next = await api.getMaterial(materialId);
        if (currentMaterialIdRef.current === materialId) setDetail(next);
      } catch (reason) {
        if (currentMaterialIdRef.current === materialId)
          setActionError(reason instanceof Error ? reason.message : '处理完成，但材料详情刷新失败');
      }
    },
    [api, materialId],
  );

  async function start(versionId: string) {
    setBusyId(versionId);
    setActionError('');
    try {
      const session = await api.startSession(versionId);
      navigate('/sessions/' + session.session.id);
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : '无法开始练习');
    } finally {
      setBusyId('');
    }
  }

  async function attachAudio(file?: File) {
    if (!file) return;
    setAudioBusy(true);
    setActionError('');
    try {
      setDetail(await api.attachMaterialAudio(materialId, file));
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : '添加音频失败');
    } finally {
      setAudioBusy(false);
    }
  }

  if (loading) return <LoadingState label={t('正在读取材料')} />;
  if (error) return <ErrorState message={t(error)} onRetry={() => void load()} />;
  if (!detail) return null;
  if (
    !preparingAudio &&
    (!overviewConfirmed || !matchingOverviewVersions.length) &&
    !reviewExerciseId
  )
    return selectionError ? (
      <ErrorState message={t(selectionError)} />
    ) : (
      <LoadingState label={t('正在进入当前制作阶段')} />
    );

  const { material, revision, segments } = detail;
  const hasPractice = exerciseVersions.some(({ version }) => version.status !== 'archived');
  const completedStages: MaterialWorkflowStage[] = [
    ...(overviewConfirmed ? (['transcript'] as const) : []),
    ...(hasPractice ? (['cloze'] as const) : []),
  ];

  function editPath(
    stage: 'transcript' | 'cloze',
    revisionId: string | null = revision?.id ?? null,
    segmentId?: string,
    exerciseId?: string,
  ) {
    const params = new URLSearchParams({ step: stage });
    if (revisionId) params.set('revision', revisionId);
    if (exerciseId) params.set('exercise', exerciseId);
    if (segmentId) params.set('segment', segmentId);
    return '/materials/' + material.id + '/edit?' + params.toString();
  }

  function navigateStage(stage: MaterialWorkflowStage) {
    if (stage === 'overview') {
      const params = new URLSearchParams(searchKey);
      params.set('step', 'overview');
      setSearchParams(params);
      return;
    }
    if (stage === 'transcript') {
      navigate(
        editPath(
          'transcript',
          selectedVersion?.materialRevisionId ?? revision?.id,
          undefined,
          selectedVersion?.id,
        ),
      );
      return;
    }
    navigate(
      editPath(
        'cloze',
        selectedVersion?.materialRevisionId ?? revision?.id,
        undefined,
        selectedVersion?.id,
      ),
    );
  }

  const sourceToFinalize = selectedSource ?? detail;
  const pendingIds = new Set(
    transcriptReviewSummary(sourceToFinalize.material, sourceToFinalize.segments)
      .sentences.filter((sentence) => sentence.messages.length)
      .map((sentence) => sentence.id),
  );
  const pendingSegments = sourceToFinalize.segments.filter((segment) => pendingIds.has(segment.id));
  const finalizationIssues = [
    ...(!selectedVersion ? ['还没有挖空方案，请先完成第二阶段。'] : []),
    ...(!material.mediaId || !material.durationMs
      ? ['尚未添加有效音频，暂时不能生成可听写材料。']
      : []),
    ...(selectedVersion && !selectedVersion.blankIds.length
      ? ['当前方案没有挖空，请添加至少一个空。']
      : []),
    ...(pendingSegments.length
      ? [`还有 ${pendingSegments.length} 句需要校对音频时间或确认定位。`]
      : []),
    ...(selectionError ? [selectionError] : []),
  ];
  const selectionLoading = Boolean(selectedVersion && !selectedExercise && !selectionError);

  async function finalizeMaterial() {
    if (busyId || !selectedVersion) return;
    if (finalizationIssues.length) {
      setActionError('请先处理下方列出的问题，再生成学习材料。');
      return;
    }
    setBusyId(selectedVersion.id);
    setActionError('');
    setPublicationNotice('');
    try {
      const published = await api.publishExercise(selectedVersion.id, selectedVersion.version);
      setDetail((current) =>
        current
          ? {
              ...current,
              exercises: current.exercises.map((entry) => ({
                ...entry,
                versions: entry.versions.map((version) =>
                  version.id === published.id ? published : version,
                ),
              })),
            }
          : current,
      );
      setPublicationNotice('学习材料已生成，现在可以开始听写，也可以加入合集安排每日学习。');
      try {
        setDetail(await api.getMaterial(materialId));
      } catch {
        setActionError('学习材料已生成，但详情刷新失败。可刷新页面查看。');
      }
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : '生成学习材料失败，请检查后重试。');
    } finally {
      setBusyId('');
    }
  }

  return (
    <div className="page-stack material-overview-page">
      <Link className="back-link back-link--mobile" to="/materials">
        <ArrowLeft size={15} />
        {t('返回材料库')}
      </Link>
      <div className="material-hero">
        <div className="material-hero-cover">
          <FileAudio2 size={28} />
        </div>
        <div className="material-hero-copy">
          <h1>{material.title}</h1>
          <p>
            {[material.series, material.chapter, material.narrator].filter(Boolean).join(' · ') ||
              t('个人学习材料')}
          </p>
          <div className="material-meta-line">
            <span>
              <Clock3 size={14} />
              {formatDuration(material.durationMs)}
            </span>
            <span>
              {t('加入于 {0}', undefined, [
                formatDate(material.createdAt, { year: 'numeric' }, locale),
              ])}
            </span>
            {material.difficulty ? <span className="tag">{material.difficulty}</span> : null}
            {practiceVersion && selectedVersion?.status !== 'ready' ? (
              <span className="status-tag status-tag--ready">{t('已有发布版本可练')}</span>
            ) : null}
            {selectedVersion?.status === 'ready' ? (
              <span className="status-tag status-tag--ready">{t('已发布可练')}</span>
            ) : selectedVersion ? (
              <span className="status-tag status-tag--draft">{t('未发布草稿')}</span>
            ) : !practiceVersion ? (
              <span className="status-tag status-tag--draft">{t('尚未生成练习')}</span>
            ) : null}
          </div>
        </div>
        <div className="material-hero-actions">
          {practiceVersion && !preparingAudio ? (
            <button
              className="button button--primary"
              disabled={Boolean(busyId)}
              onClick={() => void start(practiceVersion.id)}
            >
              <Play size={16} />
              {busyId === practiceVersion.id ? t('正在打开…') : t('开始听写')}
            </button>
          ) : null}
          {!material.mediaId ? (
            <>
              <input
                ref={audioInput}
                className="visually-hidden"
                type="file"
                tabIndex={-1}
                accept=".mp3,.m4a,.wav,audio/mpeg,audio/mp4,audio/wav"
                onChange={(event) => void attachAudio(event.target.files?.[0])}
              />
              <MaterialAudioActions
                materialId={material.id}
                revisionId={sourceToFinalize.revision?.id}
                primarySynthesis={!practiceVersion || preparingAudio}
                canSynthesize={sourceToFinalize.segments.some(
                  (segment) =>
                    !segment.excludedFromExercises && !segment.metadata && segment.text.trim(),
                )}
                uploadBusy={audioBusy}
                onAttach={() => audioInput.current?.click()}
                onAudio={(next) => {
                  setDetail(next);
                  setSelectedSource(next);
                }}
              />
            </>
          ) : (
            <span className="audio-present">
              <Check size={14} />
              {t('音频已附加')}
            </span>
          )}
          <Link
            to={editPath(
              'transcript',
              sourceToFinalize.revision?.id ?? null,
              undefined,
              selectedVersion?.id,
            )}
            className="button button--outline"
          >
            <SquarePen size={16} />
            {t('编辑文稿', 'Edit transcript')}
          </Link>
          {sourceToFinalize.revision ? (
            <SubtitleExportButton revisionId={sourceToFinalize.revision.id} />
          ) : null}
          <Link
            to={'/collections?suggestMaterial=' + encodeURIComponent(material.id)}
            className="button button--outline"
          >
            {t('加入合集')}
          </Link>
          <button
            type="button"
            className="button button--quiet"
            onClick={() => setEditingDetails(true)}
          >
            <Pencil size={16} />
            {t('编辑信息', 'Edit details')}
          </button>
          <MaterialDeleteButton
            materialId={material.id}
            title={material.title}
            onDeleted={() => navigate('/materials')}
          />
        </div>
      </div>
      {editingDetails ? (
        <MaterialDetailsDialog
          material={material}
          onClose={() => setEditingDetails(false)}
          onSaved={(next) => {
            setDetail((current) => (current ? { ...current, material: next.material } : current));
            setEditingDetails(false);
          }}
        />
      ) : null}
      {actionError ? <ErrorState message={t(actionError)} /> : null}
      <MaterialWorkflowNavigation
        stage={preparingAudio ? 'transcript' : 'overview'}
        completed={completedStages}
        onNavigate={navigateStage}
        locked={
          preparingAudio
            ? {
                cloze: t('先完成文稿与音频校对', 'Review the transcript and audio first'),
                overview: t('先完成文稿校对和挖空', 'Finish transcript review and cloze first'),
              }
            : undefined
        }
      />
      {!preparingAudio ? (
        <section className="material-finalization" aria-label={t('生成学习材料')}>
          <div className="material-finalization__heading">
            <div>
              <h2>{selectedVersion?.status === 'ready' ? t('学习材料已就绪') : t('完成制作')}</h2>
              <p>
                {selectedVersion
                  ? t('{0} · {1} 空', undefined, [
                      selectedVersion.title,
                      selectedVersion.blankIds.length,
                    ])
                  : t('检查原文、音频和挖空后，生成可开始听写的学习材料。')}
              </p>
            </div>
            {selectedVersion?.status !== 'ready' ? (
              <button
                className="button button--primary"
                disabled={Boolean(busyId) || selectionLoading}
                onClick={() => (selectedVersion ? void finalizeMaterial() : navigateStage('cloze'))}
              >
                {busyId ? <LoaderCircle size={16} className="spin" /> : <Check size={16} />}
                {busyId ? t('正在生成…') : t('生成学习材料')}
              </button>
            ) : null}
          </div>
          {publicationNotice ? (
            <p className="notice notice--success" role="status">
              {t(publicationNotice)}
            </p>
          ) : null}
          {selectedVersion?.status !== 'ready' ? (
            selectionLoading ? (
              <p role="status">{t('正在检查原文和音频定位…')}</p>
            ) : finalizationIssues.length ? (
              <div className="material-finalization__issues">
                <ul>
                  {finalizationIssues.map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
                <div>
                  <Link
                    className="button button--outline button--small"
                    to={
                      editPath(
                        'transcript',
                        selectedVersion?.materialRevisionId ?? revision?.id,
                        pendingSegments[0]?.id,
                        selectedVersion?.id,
                      ) + (material.mediaId && pendingSegments.length ? '&review=alignment' : '')
                    }
                  >
                    {t('补齐原文与音频定位')}
                  </Link>
                  {!selectedVersion || !selectedVersion.blankIds.length ? (
                    <button
                      className="button button--quiet button--small"
                      onClick={() => navigateStage('cloze')}
                    >
                      {t('制作挖空方案')}
                    </button>
                  ) : null}
                </div>
              </div>
            ) : (
              <p>{t('内容已具备生成条件。确认后将发布当前原文与挖空方案。')}</p>
            )
          ) : null}
        </section>
      ) : null}
      <MaterialWorkbench
        key={material.id}
        detail={sourceToFinalize}
        inlineTranscript={preparingAudio}
        submittedGenerationTaskId=""
        onGenerationTaskObserved={noopTask}
        onTaskSettled={handleMaterialTaskSettled}
        onActiveGenerationChange={noopTask}
        onTaskQueueReady={noopTask}
        generationFirst={false}
        editingExerciseId={selectedVersion?.id}
        onEditSegment={(segmentId) =>
          navigate(
            editPath(
              'transcript',
              sourceToFinalize.revision?.id ?? null,
              segmentId,
              selectedVersion?.id,
            ),
          )
        }
      >
        {null}
      </MaterialWorkbench>
      {!preparingAudio ? (
        <>
          <MaterialExerciseList
            availableVersions={availableVersions}
            selectedVersion={selectedVersion}
            revision={revision}
            showAllVersions={showAllVersions}
            setShowAllVersions={setShowAllVersions}
            navigateStage={navigateStage}
            setReviewExerciseId={setReviewExerciseId}
            setPublicationNotice={setPublicationNotice}
            setSearchParams={setSearchParams}
          />
          {reviewExerciseId ? (
            <ExerciseReviewDialog
              materialId={material.id}
              exerciseId={reviewExerciseId}
              onClose={() => setReviewExerciseId(null)}
              onSaved={(id) => {
                void refreshAfterReview(id).catch((reason) =>
                  setActionError(
                    reason instanceof Error ? reason.message : '微调已保存，总览刷新失败',
                  ),
                );
              }}
            />
          ) : null}
        </>
      ) : null}
      {detail.revision ? (
        <SegmentTranslations revisionId={detail.revision.id} segments={detail.segments} />
      ) : null}
      {material.mediaId && material.durationMs ? (
        <details className="material-audio-disclosure">
          <StudioSummary>{t('音频播放与跳过区间')}</StudioSummary>
          <AudioRegionEditor
            materialId={material.id}
            mediaId={material.mediaId}
            durationMs={material.durationMs}
          />
        </details>
      ) : null}
    </div>
  );
}
