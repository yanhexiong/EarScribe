import { useLanguage } from '../../i18n/context';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react';
import { Languages, LoaderCircle } from 'lucide-react';
import type { AudioAlignmentPlayback } from '../../components/audio-alignment-editor';
import type { MediaWaveform } from '../../api/http-api';
import { videoFrameUrl } from '../../api/proposed';
import { useReviewTranslations } from './use-review-translations';
import { reviewTimelineCues } from './review-timeline-logic';
import { resolveSegmentStarts } from '../../lib/segment-timing';
import { countReviewSentences, patchTranscriptSegment } from './review-logic';
import { ReviewCurrentEditor } from './review-current-editor';
import { ReviewTimingPanel } from './review-timing-panel';
import { useReviewTiming } from './use-review-timing';
import { ReviewResizeHandle } from './review-resize-handle';
import {
  MIN_VIDEO_WIDTH,
  readPlaybackLevel,
  readReviewLayout,
  resolveVideoWidth,
  writePlaybackLevel,
  writeReviewLayout,
} from './review-layout';
import { useReviewStructureEdits } from './use-review-structure-edits';
import { ReviewSentenceTable } from './review-sentence-table';
import { ReviewVideoPreview } from './review-video-preview';
import type { EditableTranscriptSegment } from './review-workspace-types';
import type { ReviewTranslationSaveState } from './use-review-translations';
import { buildReviewSentences, translationStatus } from './review-rows';
import { ReviewKeyboardHelp } from './review-keyboard-help';
import { useShortcutOverrides } from '../../lib/shortcut-settings';
import { shortcutContextBlocked } from '../../lib/shortcuts';
import { matchReviewShortcut } from './review-keyboard';
import { ReviewTranslationTools } from './review-translation-tools';
import { ReviewTranslationImportDialog } from './review-translation-import-dialog';
import { ReviewWorkspaceToolbar } from './review-workspace-toolbar';
import { ReviewCompletionDialog } from './review-completion-dialog';
import { ReviewSentenceMenu, type ReviewSentenceMenuTarget } from './review-sentence-menu';
import './review-dialog.css';
import type { AutosaveStatus } from './review-autosave-status';
import {
  type TranscriptHistory,
  emptyTranscriptHistory,
  remapTranscriptHistory,
  recordTranscriptEdit,
  redoTranscriptEdit,
  undoTranscriptEdit,
} from './review-history';
import './review-workspace.css';
import './review-workspace-shell.css';

const ReviewRecognitionDialog = lazy(() =>
  import('./review-recognition-dialog').then((module) => ({
    default: module.ReviewRecognitionDialog,
  })),
);
// Fetch the timeline together with this module rather than on first render: its loading
// placeholder cannot match the loaded height exactly at every viewport.
const reviewTimelineModule = import('./review-timeline');
const ReviewTimeline = lazy(() =>
  reviewTimelineModule.then((module) => ({ default: module.ReviewTimeline })),
);

export interface TranscriptReviewWorkspaceProps {
  materialId: string;
  mediaId: string | null;
  audioUrl: string | null;
  loadWaveform?: (signal: AbortSignal) => Promise<MediaWaveform>;
  durationMs: number | null;
  revisionId: string | null;
  revisionNumber: number;
  transcriptKind: 'provided' | 'transcription' | 'edited' | null;
  isSubtitleRevision?: boolean;
  segments: EditableTranscriptSegment[];
  activeSegmentId: string;
  disabled?: boolean;
  busy?: boolean;
  speechModel: string;
  speechConfigured: boolean;
  canComplete: boolean;
  hasUnsavedSegments: boolean;
  autosaveStatus: AutosaveStatus;
  /** Set when an autosave moved the sentences to a working draft with new ids. */
  segmentIdRemap: { revisionId: string; map: Record<string, string> } | null;
  /** Subtitle-style manual timing; it takes the sentence editor's place while on. */
  timing?: boolean;
  onTimingChange?: (timing: boolean) => void;
  /** A translation import finished: per-sentence review flags changed on the server. */
  onTranslationsImported?: () => void;
  onSaveAndSwitchRevision: (revisionId: string) => Promise<boolean>;
  onDiscardAndSwitchRevision: (revisionId: string) => void;
  onSelect: (id: string) => void;
  onSegmentsChange: (segments: EditableTranscriptSegment[]) => void;
  onConfirmCurrent: () => void;
  /** Confirms several sentences in one save. */
  onConfirmSentences: (ids: string[]) => void;
  onSaveDraft: () => Promise<{ revisionId: string; segments: readonly { id: string }[] } | null>;
  onComplete: () => void;
  onOpenProcessing: () => void;
  onRecognitionBusyChange: (busy: boolean) => void;
  onRegisterTranslationAwaitInFlight: (awaitInFlight: () => Promise<boolean>) => void;
  onRegisterTranslationCommit: (commit: () => void) => void;
  onRegisterTranslationDrafts: (drafts: Record<string, string>) => void;
}

export function TranscriptReviewWorkspace({
  materialId,
  mediaId,
  audioUrl,
  loadWaveform,
  durationMs,
  revisionId,
  revisionNumber,
  transcriptKind,
  isSubtitleRevision = false,
  segments,
  activeSegmentId,
  disabled = false,
  busy = false,
  speechModel,
  speechConfigured,
  canComplete,
  hasUnsavedSegments,
  autosaveStatus,
  segmentIdRemap,
  timing = false,
  onTimingChange,
  onTranslationsImported,
  onSaveAndSwitchRevision,
  onDiscardAndSwitchRevision,
  onSelect,
  onSegmentsChange,
  onConfirmCurrent,
  onConfirmSentences,
  onSaveDraft,
  onComplete,
  onOpenProcessing,
  onRecognitionBusyChange,
  onRegisterTranslationAwaitInFlight,
  onRegisterTranslationCommit,
  onRegisterTranslationDrafts,
}: TranscriptReviewWorkspaceProps) {
  const { locale, t } = useLanguage();
  const player = useRef<AudioAlignmentPlayback>(null);
  // The timeline loads lazily; a seek asked for before its player exists waits for it.
  const queuedSeekRef = useRef<number | null>(null);
  const attachPlayer = useCallback((handle: AudioAlignmentPlayback | null) => {
    player.current = handle;
    if (handle && queuedSeekRef.current !== null) {
      handle.seek(queuedSeekRef.current);
      queuedSeekRef.current = null;
    }
  }, []);
  const seekPlayer = useCallback((atMs: number) => {
    if (player.current) player.current.seek(atMs);
    else queuedSeekRef.current = atMs;
  }, []);
  const sentenceTextArea = useRef<HTMLTextAreaElement>(null);
  const workspaceMainRef = useRef<HTMLDivElement>(null);
  const leftColumnRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState(readReviewLayout);
  const [playbackLevel, setPlaybackLevel] = useState(readPlaybackLevel);
  const [videoSpace, setVideoSpace] = useState({ frameHeight: 0, mainWidth: 0 });
  const video = resolveVideoWidth(layout.videoWidth, {
    ...videoSpace,
    listMinimum: LIST_MINIMUM_WIDTH,
  });
  const layoutStyle: CSSProperties & { '--review-video-width': string } = {
    '--review-video-width': `${video.width}px`,
  };
  const [history, setHistory] =
    useState<TranscriptHistory<EditableTranscriptSegment>>(
      emptyTranscriptHistory<EditableTranscriptSegment>(),
    );
  const [positionMs, setPositionMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [looping, setLooping] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [waveform, setWaveform] = useState<MediaWaveform | null>(null);
  const [videoReady, setVideoReady] = useState(false);
  const [showTranscriptOverlay, setShowTranscriptOverlay] = useState(true);
  const toggleTranscriptOverlay = () => setShowTranscriptOverlay((visible) => !visible);
  const [videoDurationMs, setVideoDurationMs] = useState<number | null>(null);
  const updateVideoSource = useCallback((available: boolean, duration: number | null) => {
    setVideoReady(available);
    setVideoDurationMs(duration);
  }, []);
  const [startValid, setStartValid] = useState(true);
  const [endValid, setEndValid] = useState(true);
  const [timecodeResetToken, resetTimecodes] = useState(0);
  const [recognitionOpen, setRecognitionOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [translationImportOpen, setTranslationImportOpen] = useState(false);
  const [sentenceMenu, setSentenceMenu] = useState<ReviewSentenceMenuTarget | null>(null);
  const [pickedIds, setPickedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [revealToken, setRevealToken] = useState(0);
  const workspaceRef = useRef<HTMLElement>(null);
  const [notice, setNotice] = useState('');
  const [completionOpen, setCompletionOpen] = useState(false);
  const [focusSearch, setFocusSearch] = useState<(() => void) | null>(null);
  const translation = useReviewTranslations(revisionId);
  const current = segments.find((segment) => segment.id === activeSegmentId) ?? null;
  const resolvedSegments = useMemo(
    () =>
      resolveSegmentStarts(segments, {
        hasAudio: Boolean(mediaId),
        durationMs,
      }),
    [durationMs, mediaId, segments],
  );
  const resolvedById = useMemo(
    () => new Map(resolvedSegments.map((segment) => [segment.id, segment])),
    [resolvedSegments],
  );
  const translationItem = current ? translation.bySegmentId.get(current.id) : undefined;
  const translationDraft = current
    ? (current.translationDraft ?? translation.drafts[current.id] ?? translationItem?.text ?? '')
    : '';
  const sentences = useMemo(
    () =>
      buildReviewSentences(
        segments,
        translation.bySegmentId,
        transcriptKind,
        resolvedById,
        durationMs,
        isSubtitleRevision,
        translation.loaded,
        locale,
      ),
    [
      durationMs,
      segments,
      translation.bySegmentId,
      transcriptKind,
      resolvedById,
      isSubtitleRevision,
      translation.loaded,
      locale,
    ],
  );
  const counts = useMemo(() => countReviewSentences(sentences), [sentences]);
  const currentSentence = sentences.find((sentence) => sentence.id === activeSegmentId) ?? null;
  // Picked rows that still exist (deleting or undoing can remove them).
  const selectedIds = useMemo(() => {
    const present = new Set(sentences.map((sentence) => sentence.id));
    return new Set([...pickedIds].filter((id) => present.has(id)));
  }, [pickedIds, sentences]);
  const chineseCount = sentences.filter((sentence) => sentence.sourceHasChinese).length;
  const menuSentences = sentenceMenu
    ? sentences.filter((sentence) => sentenceMenu.ids.includes(sentence.id))
    : [];
  const activeIndex = segments.findIndex((segment) => segment.id === activeSegmentId);
  const previousSegment = segments[activeIndex - 1];
  const nextSegment = segments[activeIndex + 1];
  const canMergePrevious = Boolean(
    previousSegment && !previousSegment.excluded && !previousSegment.source.metadata && current,
  );
  const canMergeNext = Boolean(
    nextSegment && !nextSegment.excluded && !nextSegment.source.metadata && current,
  );
  const timelineCues = useMemo(
    () => reviewTimelineCues(segments, resolvedById),
    [segments, resolvedById],
  );

  useEffect(() => {
    // An autosave fork keeps the same transcript under new ids; any other switch starts over.
    setHistory((current) =>
      segmentIdRemap && segmentIdRemap.revisionId === revisionId
        ? remapTranscriptHistory(current, segmentIdRemap.map)
        : emptyTranscriptHistory<EditableTranscriptSegment>(),
    );
  }, [revisionId]);

  useEffect(() => {
    const timer = window.setTimeout(() => writeReviewLayout(layout), 150);
    return () => window.clearTimeout(timer);
  }, [layout]);

  useEffect(() => {
    const timer = window.setTimeout(() => writePlaybackLevel(playbackLevel), 150);
    return () => window.clearTimeout(timer);
  }, [playbackLevel]);

  // The video column follows the height the grid gives it, so a taller window means a larger picture.
  useEffect(() => {
    const main = workspaceMainRef.current;
    const left = leftColumnRef.current;
    if (!main || !left) return;
    const measure = () =>
      setVideoSpace((value) => {
        const next = {
          frameHeight: left.clientHeight - VIDEO_CONTROLS_ALLOWANCE,
          mainWidth: main.clientWidth,
        };
        return value.frameHeight === next.frameHeight && value.mainWidth === next.mainWidth
          ? value
          : next;
      });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    observer.observe(left);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    onRegisterTranslationAwaitInFlight(translation.awaitInFlight);
  }, [onRegisterTranslationAwaitInFlight, translation.awaitInFlight]);

  useEffect(() => {
    onRegisterTranslationCommit(translation.acknowledgePersistedDrafts);
  }, [onRegisterTranslationCommit, translation.acknowledgePersistedDrafts]);

  useEffect(() => {
    onRegisterTranslationDrafts(translation.dirtyDrafts);
  }, [onRegisterTranslationDrafts, translation.dirtyDrafts]);

  const registerSearchFocus = useCallback((focus: () => void) => setFocusSearch(() => focus), []);

  function replace(next: EditableTranscriptSegment[]) {
    const withTranslationDrafts = (items: EditableTranscriptSegment[]) =>
      items.map((segment) => ({
        ...segment,
        translationNeedsReview:
          segment.translationNeedsReview ?? segment.source.translationNeedsReview ?? false,
        translationDraft:
          segment.translationDraft ??
          translation.drafts[segment.id] ??
          translation.bySegmentId.get(segment.id)?.text ??
          '',
      }));
    const previous = withTranslationDrafts(segments);
    const updated = withTranslationDrafts(next);
    setHistory((currentHistory) => recordTranscriptEdit(currentHistory, previous));
    onSegmentsChange(updated);
    translation.replaceSegmentDrafts(
      updated,
      updated.flatMap((segment) => (segment.originSegmentId ? [segment.originSegmentId] : [])),
    );
    setNotice('');
  }

  function commit(next: EditableTranscriptSegment[]) {
    onSegmentsChange(next);
    translation.replaceSegmentDrafts(next);
  }

  const structureEdits = useReviewStructureEdits({
    revisionId,
    current,
    segments,
    mediaId,
    positionMs,
    resolvedById,
    translation,
    replace,
    commit,
    onSelect,
    onSaveDraft,
    setNotice,
  });

  const timingActive = timing && Boolean(mediaId);
  const timingTools = useReviewTiming({
    active: timingActive,
    segments,
    activeSegmentId,
    durationMs,
    player,
    seek: seekPlayer,
    positionMs,
    playing,
    playbackRate,
    segmentIdRemap,
    onSelect,
    replace,
    setNotice,
    onExit: () => {
      onTimingChange?.(false);
      requestAnimationFrame(() => workspaceRef.current?.focus());
    },
  });

  function updateSegment(id: string, patch: Partial<EditableTranscriptSegment>) {
    structureEdits.clearTranslationSplitProposal();
    if ('startMs' in patch || 'endMs' in patch) resetTimecodes((value) => value + 1);
    const next = patchTranscriptSegment(segments, id, patch);
    if (next.some((segment, index) => segment !== segments[index])) replace(next);
  }

  function undo() {
    if (disabled || busy || !history.past.length) return;
    const result = undoTranscriptEdit(history, segments);
    if (!result) return;
    structureEdits.clearTranslationSplitProposal();
    setHistory(result.history);
    const restored = result.segments.map((segment) => ({
      ...segment,
      translationDraft:
        segment.translationDraft ??
        translation.drafts[segment.id] ??
        translation.bySegmentId.get(segment.id)?.text ??
        '',
    }));
    onSegmentsChange(restored);
    translation.replaceSegmentDrafts(restored);
    setNotice('已撤销。');
  }

  function redo() {
    if (disabled || busy || !history.future.length) return;
    const result = redoTranscriptEdit(history, segments);
    if (!result) return;
    structureEdits.clearTranslationSplitProposal();
    setHistory(result.history);
    const restored = result.segments.map((segment) => ({
      ...segment,
      translationDraft:
        segment.translationDraft ??
        translation.drafts[segment.id] ??
        translation.bySegmentId.get(segment.id)?.text ??
        '',
    }));
    onSegmentsChange(restored);
    translation.replaceSegmentDrafts(restored);
    setNotice('已重做。');
  }

  function applyReplacement(replacements: ReadonlyMap<string, string>) {
    structureEdits.clearTranslationSplitProposal();
    const next = segments.map((segment) => {
      const text = replacements.get(segment.id);
      return text === undefined ? segment : { ...segment, text };
    });
    replace(next);
    setNotice(`已替换 ${replacements.size} 句，可用 Ctrl+Z 撤销。`);
  }

  function setBoundaryFromPlayhead(side: 'start' | 'end') {
    if (!current || !currentSentence || !mediaId) return;
    if (
      (side === 'start' && currentSentence.endMs != null && positionMs >= currentSentence.endMs) ||
      (side === 'end' && currentSentence.startMs != null && positionMs <= currentSentence.startMs)
    ) {
      setNotice('播放头必须落在本句有效时间范围内。');
      return;
    }
    updateSegment(current.id, side === 'start' ? { startMs: positionMs } : { endMs: positionMs });
  }

  function stepTime(side: 'start' | 'end', amountMs: number) {
    if (!current || !currentSentence) return;
    const value = side === 'start' ? currentSentence.startMs : currentSentence.endMs;
    const nextValue = Math.round((value ?? positionMs) + amountMs);
    if (side === 'start') {
      const startMs = Math.max(0, Math.min(nextValue, (currentSentence.endMs ?? Infinity) - 1));
      updateSegment(current.id, { startMs });
    } else {
      const endMs = Math.max((currentSentence.startMs ?? -1) + 1, nextValue);
      updateSegment(current.id, {
        endMs: durationMs == null ? endMs : Math.min(durationMs, endMs),
      });
    }
  }

  function openSentenceMenu(
    id: string,
    point: { x: number; y: number },
    view: { filtered: boolean },
  ) {
    if (disabled || busy) return;
    const sentence = sentences.find((item) => item.id === id);
    if (!sentence) return;
    // Right click inside a multi-selection acts on the selection, anywhere else on that row.
    const ids =
      selectedIds.size > 1 && selectedIds.has(id)
        ? sentences.filter((item) => selectedIds.has(item.id)).map((item) => item.id)
        : [id];
    const targeted = sentences.filter((item) => ids.includes(item.id));
    onSelect(id);
    setSentenceMenu({
      // The right-clicked row goes last: the menu renders once it has become current.
      ids: [...ids.filter((item) => item !== id), id],
      ordinal: sentence.ordinal,
      excluded: targeted.every((item) => item.excluded),
      confirmed: targeted.every((item) => item.reviewState === 'confirmed'),
      chinese: targeted.some((item) => item.sourceHasChinese),
      filtered: view.filtered,
      ...point,
    });
  }

  function clearPicked() {
    setPickedIds(new Set());
  }

  async function copySentenceText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice('已复制原文。');
    } catch {
      setNotice('浏览器不允许复制，请在原文框里手动选择。');
    }
  }

  const closeSentenceMenu = useCallback((restoreFocus: boolean) => {
    setSentenceMenu(null);
    // Keyboard users return to the workspace, where the shortcuts work.
    if (restoreFocus) workspaceRef.current?.focus();
  }, []);

  const shortcutOverrides = useShortcutOverrides();
  function handleWorkspaceKey(event: KeyboardEvent<HTMLElement>) {
    if (disabled || busy || shortcutContextBlocked(event.nativeEvent)) return;
    if (timingTools.handleKeyDown(event)) return;
    const action = matchReviewShortcut(event.nativeEvent, shortcutOverrides, selectedIds.size > 0);
    if (!action) return;
    event.preventDefault();
    switch (action) {
      case 'clear-selection':
        clearPicked();
        break;
      case 'transcript.search':
        focusSearch?.();
        break;
      case 'transcript.prev':
        selectAdjacent(-1);
        break;
      case 'transcript.next':
        selectAdjacent(1);
        break;
      case 'transcript.undo':
        undo();
        break;
      case 'transcript.redo':
        redo();
        break;
      case 'transcript.markStart':
        if (event.target instanceof Element && event.target.closest('.audio-alignment-editor'))
          player.current?.markBoundary('start');
        else setBoundaryFromPlayhead('start');
        break;
      case 'transcript.markEnd':
        if (event.target instanceof Element && event.target.closest('.audio-alignment-editor'))
          player.current?.markBoundary('end');
        else setBoundaryFromPlayhead('end');
        break;
      case 'transcript.help':
        setHelpOpen(true);
        break;
      case 'transcript.replay':
        player.current?.replayCurrent();
        break;
      case 'transcript.loop':
        player.current?.toggleLoop();
        break;
      case 'transcript.split':
        structureEdits.splitCurrent();
        break;
      case 'transcript.merge':
        structureEdits.mergeNext();
        break;
      case 'transcript.delete':
        if (selectedIds.size > 1) {
          if (structureEdits.deleteSegments([...selectedIds])) clearPicked();
        } else if (current) structureEdits.deleteSegments([current.id]);
        break;
      case 'transcript.save':
        if (startValid && endValid) void onSaveDraft();
        break;
      case 'transcript.translation':
        if (videoReady) toggleTranscriptOverlay();
        break;
      case 'transcript.audition':
        player.current?.replayCurrent();
        break;
      case 'transcript.complete':
        askToComplete();
        break;
      case 'transcript.confirm':
        if (startValid && endValid) onConfirmCurrent();
        else setNotice('请先修正本句的无效时间码。');
        break;
      case 'transcript.playToggle':
        player.current?.togglePlayback();
        break;
    }
  }

  function selectAdjacent(direction: -1 | 1) {
    const list = sentences.filter((sentence) => !sentence.excluded);
    const index = list.findIndex((sentence) => sentence.id === activeSegmentId);
    const next = list[index + direction];
    if (next) onSelect(next.id);
  }

  function askToComplete() {
    if (!canComplete || !startValid || !endValid || disabled || busy) return;
    const pending = sentences.filter(
      (sentence) => !sentence.excluded && sentence.reviewState !== 'confirmed',
    ).length;
    if (pending) setCompletionOpen(true);
    else onComplete();
  }

  return (
    <section
      ref={workspaceRef}
      className="transcript-review-workspace"
      aria-label={t('文稿校对工作区')}
      data-testid="transcript-review-workspace"
      onKeyDown={handleWorkspaceKey}
      tabIndex={-1}
    >
      <ReviewWorkspaceToolbar
        counts={counts}
        materialId={materialId}
        revisionId={revisionId}
        revisionNumber={revisionNumber}
        dirty={hasUnsavedSegments || Object.keys(translation.getDirtyDrafts()).length > 0}
        autosaveStatus={autosaveStatus}
        timing={timingActive}
        canTime={Boolean(mediaId)}
        onToggleTiming={() => onTimingChange?.(!timingActive)}
        busy={busy}
        disabled={disabled || !startValid || !endValid}
        canComplete={canComplete && startValid && endValid}
        onSaveAndSwitchRevision={onSaveAndSwitchRevision}
        onDiscardAndSwitchRevision={onDiscardAndSwitchRevision}
        onOpenProcessing={onOpenProcessing}
        onSaveDraft={onSaveDraft}
        onComplete={askToComplete}
      >
        <ReviewTranslationTools
          sentences={sentences}
          data={translation.data}
          error={t(translation.error)}
          starting={translation.starting}
          task={translation.task}
          onGenerateMissing={(segmentIds) => void translation.generateMissing(segmentIds)}
          onImport={revisionId ? () => setTranslationImportOpen(true) : undefined}
          onCancel={() => void translation.cancel()}
        />
        {chineseCount ? (
          <button
            type="button"
            className="button button--outline button--small"
            disabled={disabled || busy}
            data-tooltip={t(
              '把混进英文原文的中文移到译文；已有译文的句子直接去掉，只有中文的句子删除',
            )}
            onClick={() => structureEdits.removeSourceChinese()}
          >
            <Languages size={14} aria-hidden="true" />
            {t(' 清理原文中的中文（{0} 句）', undefined, [chineseCount])}
          </button>
        ) : null}
      </ReviewWorkspaceToolbar>
      {notice ? (
        <p className="notice notice--neutral notice--toast" role="status">
          {t(notice)}
        </p>
      ) : null}
      <div className="transcript-review-workspace__main" ref={workspaceMainRef} style={layoutStyle}>
        <div className="transcript-review-workspace__left" ref={leftColumnRef}>
          <ReviewVideoPreview
            materialId={materialId}
            revisionId={revisionId}
            hasAudio={Boolean(mediaId)}
            waveform={waveform}
            showTranscriptOverlay={showTranscriptOverlay}
            onToggleTranscriptOverlay={toggleTranscriptOverlay}
            sentence={currentSentence}
            positionMs={positionMs}
            durationMs={videoDurationMs ?? durationMs}
            playing={playing}
            playbackRate={playbackRate}
            looping={looping}
            volume={playbackLevel.volume}
            muted={playbackLevel.muted}
            onTogglePlayback={() => player.current?.togglePlayback()}
            onSetPlaybackRate={(rate) => player.current?.setPlaybackRate(rate)}
            onToggleLoop={() => player.current?.toggleLoop()}
            onVolumeChange={(volume) => setPlaybackLevel({ volume, muted: false })}
            onToggleMute={() =>
              setPlaybackLevel((value) =>
                value.muted
                  ? { muted: false, volume: value.volume > 0 ? value.volume : 0.6 }
                  : { ...value, muted: true },
              )
            }
            onVideoAvailabilityChange={updateVideoSource}
          />
        </div>
        <ReviewResizeHandle
          axis="column"
          label={t('调整视频与句子表的分栏宽度')}
          value={video.width}
          minimum={MIN_VIDEO_WIDTH}
          maximum={video.maximum}
          minimumRemaining={LIST_MINIMUM_WIDTH}
          containerRef={workspaceMainRef}
          onChange={(width) =>
            // Dragging all the way out returns to "as large as the height allows".
            setLayout({ videoWidth: width >= video.maximum ? null : width })
          }
        />
        <div className="transcript-review-workspace__right">
          <ReviewSentenceTable
            sentences={sentences}
            activeId={activeSegmentId}
            disabled={disabled || busy}
            onSelect={onSelect}
            onEdit={(id) => {
              onSelect(id);
              requestAnimationFrame(() => sentenceTextArea.current?.focus());
            }}
            onReplace={applyReplacement}
            onSearchFocus={registerSearchFocus}
            onRowMenu={openSentenceMenu}
            selectedIds={selectedIds}
            onSelectionChange={(ids) => setPickedIds(new Set(ids))}
            revealToken={revealToken}
          />
        </div>
        {timingActive ? (
          <ReviewTimingPanel
            panelRef={timingTools.panelRef}
            previous={timingTools.previous}
            current={timingTools.current}
            next={timingTools.next}
            index={timingTools.index}
            total={timingTools.total}
            timed={timingTools.timed}
            holdStartMs={timingTools.holdStartMs}
            playing={playing}
            preferences={timingTools.preferences}
            onPreferencesChange={timingTools.setPreferences}
            onTogglePlayback={() => player.current?.togglePlayback()}
            onExit={() => {
              onTimingChange?.(false);
              requestAnimationFrame(() => workspaceRef.current?.focus());
            }}
          />
        ) : (
          <ReviewCurrentEditor
            sentence={currentSentence}
            textAreaRef={sentenceTextArea}
            referenceFrameUrl={
              videoReady &&
              (isSubtitleRevision ||
                translationItem?.source === 'subtitle' ||
                currentSentence?.sourceLabel === '字幕') &&
              currentSentence?.startMs != null &&
              currentSentence.endMs != null
                ? videoFrameUrl(
                    materialId,
                    Math.min(
                      (currentSentence.startMs + currentSentence.endMs) / 2,
                      Math.max(0, (videoDurationMs ?? durationMs ?? Infinity) - 1),
                    ),
                    240,
                  )
                : undefined
            }
            translationDraft={
              structureEdits.translationSplitProposal &&
              structureEdits.translationSplitProposal.secondSegmentId === current?.id
                ? structureEdits.translationSplitProposal.secondText
                : (current?.translationDraft ?? translationDraft)
            }
            translationState={translationStatus(
              translation.rowStates[current?.id ?? ''],
              translationItem,
              locale,
            )}
            translationPending={Boolean(
              currentSentence?.translationNeedsReview &&
              structureEdits.translationSplitProposal?.secondSegmentId !== current?.id,
            )}
            translationSplitProposal={
              structureEdits.translationSplitProposal &&
              structureEdits.translationSplitProposal.secondSegmentId === current?.id
                ? { firstText: structureEdits.translationSplitProposal.firstText }
                : undefined
            }
            disabled={disabled}
            busy={busy}
            startValid={startValid}
            endValid={endValid}
            timecodeResetToken={timecodeResetToken}
            onTextChange={(text) => current && updateSegment(current.id, { text })}
            onTranslationChange={structureEdits.changeCurrentTranslation}
            onFirstTranslationChange={structureEdits.updateFirstTranslationProposal}
            onConfirmTranslationSplit={structureEdits.confirmTranslationSplit}
            onTranslate={() => void structureEdits.translateCurrent()}
            onTranslationSave={() =>
              current &&
              !current.originSegmentId &&
              current.id === current.source.id &&
              current.text === current.source.text &&
              void translation.save(current.id)
            }
            onTimeChange={(side, milliseconds) =>
              current &&
              updateSegment(
                current.id,
                side === 'start' ? { startMs: milliseconds } : { endMs: milliseconds },
              )
            }
            onTimeValidity={(side, valid) =>
              side === 'start' ? setStartValid(valid) : setEndValid(valid)
            }
            onTimeStep={stepTime}
            onConfirm={onConfirmCurrent}
            onSplit={structureEdits.splitCurrent}
            onMerge={structureEdits.mergeNext}
            onMergePrevious={structureEdits.mergePrevious}
            canMergeNext={canMergeNext}
            canMergePrevious={canMergePrevious}
            onExclude={() => current && updateSegment(current.id, { excluded: !current.excluded })}
            onClearTime={() =>
              current &&
              updateSegment(current.id, { startMs: null, endMs: null, timingCleared: true })
            }
            onDelete={() => current && structureEdits.deleteSegments([current.id])}
            canDelete={segments.length > 1}
            onRecognize={() => setRecognitionOpen(true)}
            onHelp={() => setHelpOpen(true)}
          />
        )}
      </div>
      <Suspense
        fallback={
          <div className="review-timeline-loading" role="status" aria-label={t('正在载入时间轴')} />
        }
      >
        <ReviewTimeline
          materialId={materialId}
          showVideoFrames={videoReady}
          durationMs={videoDurationMs ?? durationMs}
          onSeek={(atMs) => player.current?.seek(atMs)}
          editorProps={{
            ref: attachPlayer,
            audioUrl,
            loadWaveform,
            onWaveformLoaded: setWaveform,
            segments: timelineCues,
            activeSegmentId,
            timingMode: timingActive,
            disabled: disabled || busy,
            onSelect,
            onChange: (id, range) =>
              updateSegment(id, { startMs: range.startMs, endMs: range.endMs }),
            onCompleteAndNext: (id, range) => {
              updateSegment(id, range);
              selectAdjacent(1);
            },
            onPositionChange: setPositionMs,
            onPlaybackChange: setPlaying,
            onLoopChange: setLooping,
            onPlaybackRateChange: (rate) => setPlaybackRate(rate),
            volume: playbackLevel.volume,
            muted: playbackLevel.muted,
            onUndo: undo,
            onRedo: redo,
            onCueContextMenu: (id, point) => {
              clearPicked();
              openSentenceMenu(id, point, { filtered: false });
            },
            canUndo: history.past.length > 0,
            canRedo: history.future.length > 0,
          }}
        />
      </Suspense>
      {recognitionOpen ? (
        <Suspense fallback={null}>
          <ReviewRecognitionDialog
            key={`${revisionId ?? ''}:${activeSegmentId}`}
            open={recognitionOpen}
            materialId={materialId}
            revisionId={revisionId}
            sentence={currentSentence}
            segmentIds={
              current
                ? (current.mergedSourceIds ?? [current.originSegmentId ?? current.source.id])
                : []
            }
            durationMs={durationMs}
            videoDurationMs={videoDurationMs}
            speechModel={speechModel}
            speechConfigured={speechConfigured}
            onBusyChange={onRecognitionBusyChange}
            onClose={() => setRecognitionOpen(false)}
            onApply={(text) => current && updateSegment(current.id, { text })}
          />
        </Suspense>
      ) : null}
      {sentenceMenu && current && current.id === sentenceMenu.ids.at(-1) ? (
        <ReviewSentenceMenu
          target={sentenceMenu}
          canMergePrevious={canMergePrevious}
          canMergeNext={canMergeNext}
          canConfirm={
            sentenceMenu.ids.length > 1
              ? menuSentences.some((sentence) => !sentence.excluded)
              : !current.excluded && !sentenceMenu.confirmed && startValid && endValid
          }
          canDelete={segments.length > sentenceMenu.ids.length}
          onClose={closeSentenceMenu}
          onPlay={() => player.current?.replayCurrent()}
          onReveal={() => setRevealToken((token) => token + 1)}
          onConfirm={() =>
            sentenceMenu.ids.length > 1 ? onConfirmSentences(sentenceMenu.ids) : onConfirmCurrent()
          }
          onEdit={() => requestAnimationFrame(() => sentenceTextArea.current?.focus())}
          onCopy={() => void copySentenceText(current.text)}
          onMergePrevious={structureEdits.mergePrevious}
          onMergeNext={structureEdits.mergeNext}
          onToggleExcluded={() => {
            const ids = new Set(sentenceMenu.ids);
            const excluded = !sentenceMenu.excluded;
            replace(
              segments.map((segment) => (ids.has(segment.id) ? { ...segment, excluded } : segment)),
            );
          }}
          onClearTime={() => {
            const ids = new Set(sentenceMenu.ids);
            resetTimecodes((value) => value + 1);
            replace(
              segments.map((segment) =>
                ids.has(segment.id)
                  ? { ...segment, startMs: null, endMs: null, timingCleared: true }
                  : segment,
              ),
            );
          }}
          onDelete={() => {
            if (structureEdits.deleteSegments(sentenceMenu.ids)) clearPicked();
          }}
          onClearSelection={clearPicked}
          onCleanChinese={() => {
            if (structureEdits.removeSourceChinese(sentenceMenu.ids)) clearPicked();
          }}
        />
      ) : null}
      <ReviewCompletionDialog
        open={completionOpen}
        pending={
          sentences.filter((sentence) => !sentence.excluded && sentence.reviewState !== 'confirmed')
            .length
        }
        onContinue={() => setCompletionOpen(false)}
        onComplete={() => {
          setCompletionOpen(false);
          onComplete();
        }}
      />
      <ReviewKeyboardHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
      {translationImportOpen && revisionId ? (
        <ReviewTranslationImportDialog
          open
          materialId={materialId}
          revisionId={revisionId}
          timedCount={
            sentences.filter(
              (sentence) =>
                !sentence.excluded && sentence.startMs != null && sentence.endMs != null,
            ).length
          }
          untimedCount={
            sentences.filter(
              (sentence) =>
                !sentence.excluded && (sentence.startMs == null || sentence.endMs == null),
            ).length
          }
          blockedReason={
            hasUnsavedSegments
              ? '文稿还有没保存的改动。等自动保存完成（或点「保存原文草稿」）再导入：译文按已保存的时间放进句子。'
              : null
          }
          onClose={() => setTranslationImportOpen(false)}
          onImported={() => {
            void translation.load();
            onTranslationsImported?.();
          }}
        />
      ) : null}
    </section>
  );
}

/** List minimum plus the splitter and its gaps. */
const LIST_MINIMUM_WIDTH = 500;
/** Controls bar, panel padding and the gap above it. */
const VIDEO_CONTROLS_ALLOWANCE = 56;
