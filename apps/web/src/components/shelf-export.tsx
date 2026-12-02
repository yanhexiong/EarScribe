import { StudioSelect, StudioOption } from './studio-select';
import { StudioSummary } from './studio-summary';
import { useCopy, useLanguage } from '../i18n/context';
import { confirmAction } from '../platform/confirm';
import { PlatformDownloadLink } from '../platform/links';
import { Download, FileDown, LoaderCircle, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BookshelfSummary, ShelfEntryView, TaskSummary } from '@listening/contracts';
import { taskApi } from '../api/task-api';
import {
  BackendPendingError,
  exportDownloadUrl,
  shelfExportApi,
  type ShelfExportOptions,
  type ShelfExportPlan,
  type ShelfExportRecord,
  type ShelfExportSplit,
  type ShelfExportTranslation,
} from '../api/proposed';
import { formatDate, formatDuration } from '../lib/format';
import { CapabilityGate, useImportCapabilities } from './capability-gate';
import { ComponentDependency, useComponentStatus, useMediaTools } from './component-dependencies';
import { PreviewDialog } from './preview-dialog';

import './shelf-export.css';

const planDelayMs = 400;
/** Used until the plan reports the daily plan's own minutes. */
const DEFAULT_MINUTES_PER_DAY = 20;

type DocumentLayout = NonNullable<ShelfExportOptions['document']['layout']>;

/** Chapters a part covers: every chapter of a day, or the single path of other parts. */
function partSections(part: ShelfExportPlan['parts'][number]): string {
  const paths = part.sectionPaths?.length ? part.sectionPaths : [part.sectionPath];
  return paths
    .filter((path) => path.length)
    .map((path) => path.join(' / '))
    .join(' → ');
}
const visibleParts = 8;

function childrenOf(entries: ShelfEntryView[]) {
  const groups = new Map<string | null, ShelfEntryView[]>();
  for (const entry of entries)
    groups.set(entry.parentId, [...(groups.get(entry.parentId) ?? []), entry]);
  for (const group of groups.values()) group.sort((a, b) => a.position - b.position);
  return groups;
}

/** Units below `rootId` (or the whole shelf) in catalog order. */
function unitsUnder(groups: Map<string | null, ShelfEntryView[]>, rootId: string | null) {
  const units: ShelfEntryView[] = [];
  const walk = (parentId: string | null) => {
    for (const entry of groups.get(parentId) ?? []) {
      if (entry.kind === 'unit') units.push(entry);
      else walk(entry.id);
    }
  };
  walk(rootId);
  return units;
}

/** Returns the section chain of a unit, counted from the export root (root section = level 1). */
function sectionLevels(entries: ShelfEntryView[], rootId: string | null) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  return (entry: ShelfEntryView) => {
    const path: ShelfEntryView[] = [];
    for (
      let parent = byId.get(entry.parentId ?? '');
      parent;
      parent = byId.get(parent.parentId ?? '')
    )
      path.unshift(parent);
    const start = rootId ? path.findIndex((item) => item.id === rootId) : 0;
    return start < 0 ? [] : path.slice(start);
  };
}

function maxSectionDepth(entries: ShelfEntryView[], rootId: string | null) {
  const chain = sectionLevels(entries, rootId);
  return Math.max(
    0,
    ...entries.filter((entry) => entry.kind === 'unit').map((unit) => chain(unit).length),
  );
}

/** Dictation count the frontend can know without audio durations; null for duration packing. */
function estimateParts(
  units: ShelfEntryView[],
  entries: ShelfEntryView[],
  rootId: string | null,
  split: ShelfExportSplit,
) {
  if (split.kind === 'duration' || split.kind === 'daily') return null;
  if (split.kind === 'unit') return units.length;
  const chain = sectionLevels(entries, rootId);
  const keys = units.map((unit) => {
    const path = chain(unit);
    const section = split.level === 'deepest' ? path.at(-1) : path[split.level - 1];
    return section ? 's:' + section.id : 'u:' + unit.id;
  });
  return new Set(keys).size;
}

function formatSize(bytes: number | null) {
  if (bytes == null) return '';
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

function taskStep(task: TaskSummary) {
  const step = task.progress?.steps.find((item) => item.key === task.progress?.currentStepKey);
  return [step?.label ?? task.stage, step?.detail].filter(Boolean).join(' · ');
}

const exportStatus: Record<ShelfExportRecord['status'], string> = {
  queued: '排队中',
  running: '正在导出',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已停止',
};

export function ShelfExportDialog({
  shelf,
  entries,
  rootId,
  onClose,
  onCreated,
}: {
  shelf: BookshelfSummary;
  entries: ShelfEntryView[];
  /** Section to export; null exports the whole shelf. */
  rootId: string | null;
  onClose: () => void;
  onCreated: (record: ShelfExportRecord) => void;
}) {
  const t = useCopy();
  const { capabilities, refresh: refreshCapabilities } = useImportCapabilities();
  const mediaCapability = capabilities?.find(({ id }) => id === 'local-media');
  const pdfCapability = capabilities?.find(({ id }) => id === 'document-export');
  const mediaAvailable = useMediaTools();
  const pdfComponent = useComponentStatus('pdf-export');
  const mediaUnavailable = mediaCapability
    ? mediaCapability.status !== 'ready'
    : mediaAvailable === false;
  const pdfUnavailable = pdfCapability
    ? pdfCapability.status !== 'ready'
    : pdfComponent?.source === 'missing';
  const [includeAudio, setIncludeAudio] = useState<boolean>();
  const withAudio = includeAudio ?? !mediaUnavailable;
  const audioRequirement = useRef<HTMLDivElement>(null);
  const pdfRequirement = useRef<HTMLDivElement>(null);
  const groups = useMemo(() => childrenOf(entries), [entries]);
  const allUnits = useMemo(() => unitsUnder(groups, null), [groups]);
  const root = entries.find((entry) => entry.id === rootId) ?? null;
  const [selected, setSelected] = useState<Set<string>>(
    () =>
      new Set(
        unitsUnder(groups, rootId)
          .filter((unit) => unit.availability !== 'unavailable')
          .map((unit) => unit.id),
      ),
  );
  const [mode, setMode] = useState<ShelfExportOptions['mode']>('cloze');
  const [missingExercise, setMissingExercise] =
    useState<ShelfExportOptions['missingExercise']>('sentence');
  const sectionDepth = useMemo(() => maxSectionDepth(entries, rootId), [entries, rootId]);
  // A daily workbook is the common case: one section per day of the daily plan.
  const [splitKind, setSplitKind] = useState<ShelfExportSplit['kind']>('daily');
  const [minutesPerDay, setMinutesPerDay] = useState(DEFAULT_MINUTES_PER_DAY);
  const minutesTouched = useRef(false);
  const [dailyCrossSections, setDailyCrossSections] = useState(true);
  const [layout, setLayout] = useState<DocumentLayout>('passage');
  const [sectionLevel, setSectionLevel] = useState<number | 'deepest'>('deepest');
  const [capEnabled, setCapEnabled] = useState(false);
  const [maxMinutes, setMaxMinutes] = useState(10);
  const [targetMinutes, setTargetMinutes] = useState(5);
  const [crossSections, setCrossSections] = useState(false);
  const [translationInclude, setTranslationInclude] =
    useState<ShelfExportTranslation['include']>('answers');
  const [translationMissing, setTranslationMissing] =
    useState<ShelfExportTranslation['missing']>('model');
  const [translationLayout, setTranslationLayout] =
    useState<ShelfExportTranslation['layout']>('interleaved');
  const [pauseSeconds, setPauseSeconds] = useState(4);
  const [repeat, setRepeat] = useState<1 | 2 | 3>(2);
  const [speed, setSpeed] = useState(1);
  const [includeOriginal, setIncludeOriginal] = useState(true);
  const [sentenceClips, setSentenceClips] = useState(false);
  const [format, setFormat] = useState<'docx' | 'pdf'>('docx');
  const [title, setTitle] = useState(
    (root ? shelf.title + ' · ' + root.title : shelf.title) + ' 听写讲义',
  );
  const [answers, setAnswers] = useState<ShelfExportOptions['document']['answers']>('appendix');
  const [includeTranscript, setIncludeTranscript] = useState(true);
  const [plan, setPlan] = useState<ShelfExportPlan | null>(null);
  const [planState, setPlanState] = useState<'idle' | 'loading' | 'pending' | 'error'>('idle');
  const [planError, setPlanError] = useState('');
  const [showAllParts, setShowAllParts] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const options = useMemo<ShelfExportOptions>(
    () => ({
      entryIds: allUnits.filter((unit) => selected.has(unit.id)).map((unit) => unit.id),
      mode,
      missingExercise,
      split:
        splitKind === 'daily'
          ? { kind: 'daily', minutesPerDay, crossSections: dailyCrossSections }
          : splitKind === 'duration'
            ? { kind: 'duration', targetMinutes, crossSections }
            : splitKind === 'section'
              ? { kind: 'section', level: sectionLevel, maxMinutes: capEnabled ? maxMinutes : null }
              : { kind: 'unit', maxMinutes: capEnabled ? maxMinutes : null },
      audio: { enabled: withAudio, pauseSeconds, repeat, speed, includeOriginal, sentenceClips },
      document: {
        format,
        title: title.trim(),
        answers,
        includeTranscript,
        layout,
      },
      translation: {
        include: translationInclude,
        missing: translationMissing,
        layout: translationLayout,
      },
    }),
    [
      allUnits,
      selected,
      mode,
      missingExercise,
      splitKind,
      sectionLevel,
      capEnabled,
      maxMinutes,
      targetMinutes,
      crossSections,
      minutesPerDay,
      dailyCrossSections,
      layout,
      translationInclude,
      translationMissing,
      translationLayout,
      pauseSeconds,
      repeat,
      speed,
      includeOriginal,
      withAudio,
      sentenceClips,
      format,
      title,
      answers,
      includeTranscript,
    ],
  );

  useEffect(() => {
    if (!options.entryIds.length) {
      setPlan(null);
      setPlanState('idle');
      return;
    }
    const controller = new AbortController();
    setPlanState((current) => (current === 'pending' ? current : 'loading'));
    const timer = window.setTimeout(() => {
      shelfExportApi
        .plan(shelf.id, options, controller.signal)
        .then((next) => {
          setPlan(next);
          // Start from the daily plan's minutes until the author picks their own.
          if (!minutesTouched.current && next.defaults?.minutesPerDay)
            setMinutesPerDay(next.defaults.minutesPerDay);
          setPlanState('idle');
        })
        .catch((reason) => {
          if (controller.signal.aborted) return;
          setPlan(null);
          if (reason instanceof BackendPendingError) setPlanState('pending');
          else {
            setPlanState('error');
            setPlanError(reason instanceof Error ? reason.message : '导出预览失败');
          }
        });
    }, planDelayMs);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [shelf.id, options]);

  const selectedUnits = allUnits.filter((unit) => selected.has(unit.id));
  const missingCount = selectedUnits.filter(
    (unit) => unit.availability === 'needs_exercise',
  ).length;
  const localMinutes = selectedUnits.reduce((sum, unit) => sum + unit.estimatedMinutes, 0);
  const localParts = estimateParts(
    selectedUnits.filter(
      (unit) =>
        !(mode === 'cloze' && missingExercise === 'skip' && unit.availability === 'needs_exercise'),
    ),
    entries,
    rootId,
    options.split,
  );
  const problem = !options.entryIds.length
    ? '至少选择一个单元。'
    : !options.document.title
      ? '请填写讲义标题。'
      : mode === 'cloze' && missingExercise === 'skip' && missingCount === selectedUnits.length
        ? '所选单元都还没有听写练习，可改为整句听写。'
        : '';

  function toggle(ids: string[], checked: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  async function submit() {
    if (withAudio && mediaUnavailable) {
      audioRequirement.current?.focus();
      return;
    }
    if (format === 'pdf' && pdfUnavailable) {
      pdfRequirement.current?.focus();
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      onCreated(await shelfExportApi.create(shelf.id, options));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '导出任务创建失败');
      setSubmitting(false);
    }
  }

  function renderTree(parentId: string | null, depth: number): React.ReactNode {
    return (groups.get(parentId) ?? []).map((entry) => {
      if (entry.kind === 'section') {
        const units = unitsUnder(groups, entry.id).filter(
          (unit) => unit.availability !== 'unavailable',
        );
        const count = units.filter((unit) => selected.has(unit.id)).length;
        return (
          <li key={entry.id}>
            <label className="shelf-export-tree__section" style={{ paddingLeft: depth * 18 }}>
              <input
                type="checkbox"
                checked={units.length > 0 && count === units.length}
                ref={(element) => {
                  if (element) element.indeterminate = count > 0 && count < units.length;
                }}
                disabled={!units.length}
                onChange={(event) =>
                  toggle(
                    units.map((unit) => unit.id),
                    event.target.checked,
                  )
                }
              />
              <strong>{entry.title}</strong>
              <small>
                {count} / {units.length}
              </small>
            </label>
            <ul>{renderTree(entry.id, depth + 1)}</ul>
          </li>
        );
      }
      const note =
        entry.availability === 'unavailable'
          ? t('材料不可用')
          : entry.availability === 'needs_exercise' && mode === 'cloze'
            ? missingExercise === 'skip'
              ? t('无练习，将跳过')
              : t('无练习，改为整句听写')
            : entry.estimatedMinutes
              ? t('约 {0} 分钟', undefined, [entry.estimatedMinutes])
              : '';
      return (
        <li key={entry.id}>
          <label className="shelf-export-tree__unit" style={{ paddingLeft: depth * 18 }}>
            <input
              type="checkbox"
              checked={selected.has(entry.id)}
              disabled={entry.availability === 'unavailable'}
              onChange={(event) => toggle([entry.id], event.target.checked)}
            />
            <span>{entry.title}</span>
            {note ? <small>{note}</small> : null}
          </label>
        </li>
      );
    });
  }

  const parts = plan?.parts ?? [];

  return (
    <PreviewDialog
      title={root ? t('导出「{0}」', undefined, [root.title]) : t('导出听写讲义')}
      onClose={onClose}
      busy={submitting}
      actions={
        <>
          {problem || error ? <span className="inline-error">{t(problem || error)}</span> : null}
          <button type="button" className="button button--quiet" onClick={onClose}>
            {t('取消')}
          </button>
          <button
            type="button"
            className="button button--primary"
            disabled={Boolean(problem) || submitting}
            onClick={() => void submit()}
          >
            {submitting ? <LoaderCircle className="spin" size={15} /> : <FileDown size={15} />}
            {t('开始导出')}
          </button>
        </>
      }
    >
      <div className="shelf-export">
        <section className="shelf-export__scope" aria-label={t('导出范围')}>
          <div className="shelf-export__scope-head">
            <h3>{t('导出范围')}</h3>
            <span>
              <button
                type="button"
                className="text-link"
                onClick={() =>
                  setSelected(
                    new Set(
                      allUnits
                        .filter((unit) => unit.availability !== 'unavailable')
                        .map((unit) => unit.id),
                    ),
                  )
                }
              >
                {t('全选')}
              </button>
              <button type="button" className="text-link" onClick={() => setSelected(new Set())}>
                {t('清空')}
              </button>
            </span>
          </div>
          <p>{t('每个单元是一次听写；单元较长时可在“每次听写”中按时长再分。')}</p>
          <ul className="shelf-export-tree">{renderTree(null, 0)}</ul>
        </section>

        <section className="shelf-export__options" aria-label={t('导出设置')}>
          <fieldset>
            <legend>{t('听写形式')}</legend>
            <label>
              <input
                type="radio"
                name="export-mode"
                checked={mode === 'cloze'}
                onChange={() => setMode('cloze')}
              />
              {t('挖空听写')}
              <small>{t('使用单元已发布的挖空练习，空格编号对应文末答案')}</small>
            </label>
            <label>
              <input
                type="radio"
                name="export-mode"
                checked={mode === 'sentence'}
                onChange={() => setMode('sentence')}
              />
              {t('整句听写')}
              <small>{t('每句留出书写横线，答案为原文全文')}</small>
            </label>
            {mode === 'cloze' && missingCount ? (
              <label className="shelf-export__sub">
                <span>{t('{0} 个单元还没有练习：', undefined, [missingCount])}</span>
                <StudioSelect
                  value={missingExercise}
                  onValueChange={(selectedValue) =>
                    setMissingExercise(selectedValue as ShelfExportOptions['missingExercise'])
                  }
                  aria-label={t('缺少练习的单元')}
                >
                  <StudioOption value="sentence">{t('改为整句听写')}</StudioOption>
                  <StudioOption value="skip">{t('跳过')}</StudioOption>
                </StudioSelect>
              </label>
            ) : null}
          </fieldset>

          <fieldset>
            <legend>{t('每次听写')}</legend>
            <label>
              <input
                type="radio"
                name="export-split"
                checked={splitKind === 'daily'}
                onChange={() => setSplitKind('daily')}
              />
              <span>
                {t('按天：每天约')}{' '}
                <input
                  className="shelf-export__number"
                  type="number"
                  min={1}
                  max={600}
                  value={minutesPerDay}
                  disabled={splitKind !== 'daily'}
                  onChange={(event) => {
                    minutesTouched.current = true;
                    setMinutesPerDay(Math.min(600, Math.max(1, Number(event.target.value) || 1)));
                  }}
                  aria-label={t('每天学习分钟数')}
                />{' '}
                {t('分钟')}
              </span>
              <small>
                {t(
                  '和每日计划用同一套时长估算，默认取每日计划的每天分钟数。讲义按“第 N 天”分节，内容沿用合集顺序',
                )}
              </small>
            </label>
            <label>
              <input
                type="radio"
                name="export-split"
                checked={splitKind === 'unit'}
                onChange={() => setSplitKind('unit')}
              />
              {t('按单元：一个单元一次')}
            </label>
            <label>
              <input
                type="radio"
                name="export-split"
                checked={splitKind === 'section'}
                disabled={!sectionDepth}
                onChange={() => setSplitKind('section')}
              />
              <span>
                {t('按目录：每个')}{' '}
                <StudioSelect
                  className="shelf-export__inline-select"
                  value={String(sectionLevel)}
                  disabled={splitKind !== 'section'}
                  onValueChange={(selectedValue) =>
                    setSectionLevel(selectedValue === 'deepest' ? 'deepest' : Number(selectedValue))
                  }
                  aria-label={t('按哪一级目录切分')}
                >
                  <StudioOption value="deepest">{t('单元所在的目录')}</StudioOption>
                  {Array.from({ length: sectionDepth }, (_, index) => (
                    <StudioOption key={index} value={index + 1}>
                      {t('第 {0} 级目录', 'Level {0}', [index + 1])}
                    </StudioOption>
                  ))}
                </StudioSelect>{' '}
                {t('一次')}
              </span>
              <small>
                {sectionDepth
                  ? t('同一目录下的单元合成一次听写，音频按目录顺序拼接；不在目录里的单元各自一次')
                  : t('这个范围里没有目录')}
              </small>
            </label>
            <label>
              <input
                type="radio"
                name="export-split"
                checked={splitKind === 'duration'}
                onChange={() => setSplitKind('duration')}
              />
              <span>
                {t('按音频时长：每次约')}{' '}
                <input
                  className="shelf-export__number"
                  type="number"
                  min={1}
                  max={60}
                  value={targetMinutes}
                  disabled={splitKind !== 'duration'}
                  onChange={(event) =>
                    setTargetMinutes(Math.min(60, Math.max(1, Number(event.target.value) || 1)))
                  }
                  aria-label={t('每次听写大约分钟数')}
                />{' '}
                {t('分钟')}
              </span>
              <small>{t('按原音频时长计算；短单元依次合并，长单元在句子之间切开')}</small>
            </label>
            {splitKind === 'daily' ? (
              <label className="shelf-export__nested">
                <input
                  type="checkbox"
                  checked={dailyCrossSections}
                  onChange={(event) => setDailyCrossSections(event.target.checked)}
                />
                {t('一天可以跨章节')}
                <small>{t('章节变化处会出现章节小标题')}</small>
              </label>
            ) : splitKind === 'duration' ? (
              <label className="shelf-export__nested">
                <input
                  type="checkbox"
                  checked={crossSections}
                  onChange={(event) => setCrossSections(event.target.checked)}
                />
                {t('允许跨目录合并')}
              </label>
            ) : (
              <label className="shelf-export__nested">
                <input
                  type="checkbox"
                  checked={capEnabled}
                  onChange={(event) => setCapEnabled(event.target.checked)}
                />
                <span>
                  {t('超过')}{' '}
                  <input
                    className="shelf-export__number"
                    type="number"
                    min={1}
                    max={120}
                    value={maxMinutes}
                    disabled={!capEnabled}
                    onChange={(event) =>
                      setMaxMinutes(Math.min(120, Math.max(1, Number(event.target.value) || 1)))
                    }
                    aria-label={t('每次听写最长分钟数')}
                  />{' '}
                  {t('分钟时在句子之间再分')}
                </span>
              </label>
            )}
          </fieldset>

          <fieldset>
            <legend>{t('配套音频（每次听写一个 MP3）')}</legend>
            <label>
              <input
                type="checkbox"
                checked={withAudio}
                onChange={(event) => setIncludeAudio(event.target.checked)}
              />
              {t('导出配套音频')}
            </label>
            {mediaUnavailable ? (
              <div
                ref={audioRequirement}
                tabIndex={-1}
                role="group"
                aria-label={t('配套音频要求', 'Audio export requirements')}
              >
                {mediaCapability ? (
                  <CapabilityGate
                    capability={mediaCapability}
                    buttonLabel={t('安装媒体处理工具', 'Install media tools')}
                    onRefresh={refreshCapabilities}
                  />
                ) : (
                  <ComponentDependency>
                    {t('导出配套音频需先下载媒体处理工具（FFmpeg）。可继续导出讲义文档。')}
                  </ComponentDependency>
                )}
              </div>
            ) : null}
            {withAudio ? (
              <>
                <div className="shelf-export__grid">
                  <label className="field-label">
                    {t('每句后停顿')}
                    <StudioSelect
                      value={pauseSeconds}
                      onValueChange={(selectedValue) => setPauseSeconds(Number(selectedValue))}
                    >
                      <StudioOption value={0}>{t('不停顿（原节奏）')}</StudioOption>
                      <StudioOption value={3}>{t('3 秒')}</StudioOption>
                      <StudioOption value={4}>{t('4 秒')}</StudioOption>
                      <StudioOption value={6}>{t('6 秒')}</StudioOption>
                      <StudioOption value={8}>{t('8 秒')}</StudioOption>
                    </StudioSelect>
                  </label>
                  <label className="field-label">
                    {t('每句播放')}
                    <StudioSelect
                      value={repeat}
                      onValueChange={(selectedValue) =>
                        setRepeat(Number(selectedValue) as 1 | 2 | 3)
                      }
                    >
                      <StudioOption value={1}>{t('1 遍')}</StudioOption>
                      <StudioOption value={2}>{t('2 遍')}</StudioOption>
                      <StudioOption value={3}>{t('3 遍')}</StudioOption>
                    </StudioSelect>
                  </label>
                  <label className="field-label">
                    {t('速度')}
                    <StudioSelect
                      value={speed}
                      onValueChange={(selectedValue) => setSpeed(Number(selectedValue))}
                    >
                      {[0.8, 0.9, 1, 1.1].map((rate) => (
                        <StudioOption key={rate} value={rate}>
                          {rate}×
                        </StudioOption>
                      ))}
                    </StudioSelect>
                  </label>
                </div>
                <label>
                  <input
                    type="checkbox"
                    checked={includeOriginal}
                    onChange={(event) => setIncludeOriginal(event.target.checked)}
                  />
                  {t('另附原速完整音频')}
                  <small>{t('不加停顿和重复，用于听写后通听')}</small>
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={sentenceClips}
                    onChange={(event) => setSentenceClips(event.target.checked)}
                  />
                  {t('另附逐句音频文件')}
                </label>
              </>
            ) : null}
          </fieldset>

          <fieldset>
            <legend>{t('文档')}</legend>
            <label className="field-label">
              {t('讲义标题')}
              <input
                value={title}
                maxLength={140}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <div className="shelf-export__grid">
              <label className="field-label">
                {t('格式')}
                <StudioSelect
                  value={format}
                  onValueChange={(selectedValue) => setFormat(selectedValue as 'docx' | 'pdf')}
                >
                  <StudioOption value="docx">{t('Word（.docx）', 'Word (.docx)')}</StudioOption>
                  <StudioOption value="pdf">
                    PDF{pdfUnavailable ? t('（需安装导出环境）', ' (component required)') : ''}
                  </StudioOption>
                </StudioSelect>
              </label>
              {pdfUnavailable ? (
                <div
                  ref={pdfRequirement}
                  className="shelf-export__pdf-requirements"
                  tabIndex={-1}
                  role="group"
                  aria-label={t('PDF 导出要求', 'PDF export requirements')}
                >
                  {pdfCapability ? (
                    <CapabilityGate
                      capability={pdfCapability}
                      buttonLabel={t('安装 PDF 导出组件', 'Install PDF export component')}
                      onRefresh={refreshCapabilities}
                    />
                  ) : (
                    <ComponentDependency>
                      {t('PDF 讲义需要安装 PDF 导出环境。')}
                    </ComponentDependency>
                  )}
                </div>
              ) : null}
              <label className="field-label">
                {t('答案位置')}
                <StudioSelect
                  value={answers}
                  onValueChange={(selectedValue) =>
                    setAnswers(selectedValue as ShelfExportOptions['document']['answers'])
                  }
                >
                  <StudioOption value="appendix">{t('文末附录（按节）')}</StudioOption>
                  <StudioOption value="after_each">{t('每次听写之后')}</StudioOption>
                  <StudioOption value="separate">{t('单独的答案文档')}</StudioOption>
                </StudioSelect>
              </label>
              <label className="field-label">
                {t('听写页排版')}
                <StudioSelect
                  value={layout}
                  onValueChange={(selectedValue) => {
                    const next = selectedValue as DocumentLayout;
                    setLayout(next);
                    // Side-by-side columns need one sentence per row.
                    if (next === 'passage' && translationLayout === 'columns')
                      setTranslationLayout('interleaved');
                  }}
                >
                  <StudioOption value="passage">{t('连成段落')}</StudioOption>
                  <StudioOption value="sentences">{t('一句一行')}</StudioOption>
                </StudioSelect>
              </label>
            </div>
            <label>
              <input
                type="checkbox"
                checked={includeTranscript}
                onChange={(event) => setIncludeTranscript(event.target.checked)}
              />
              {t('答案中附整段原文')}
            </label>
          </fieldset>

          <fieldset>
            <legend>{t('中文翻译')}</legend>
            <div className="shelf-export__grid">
              <label className="field-label">
                {t('译文位置')}
                <StudioSelect
                  value={translationInclude}
                  onValueChange={(selectedValue) =>
                    setTranslationInclude(selectedValue as ShelfExportTranslation['include'])
                  }
                >
                  <StudioOption value="answers">{t('答案中逐句对照')}</StudioOption>
                  <StudioOption value="handout">{t('听写页也附译文')}</StudioOption>
                  <StudioOption value="none">{t('不附译文')}</StudioOption>
                </StudioSelect>
              </label>
              <label className="field-label">
                {t('排版')}
                <StudioSelect
                  value={translationLayout}
                  disabled={translationInclude === 'none'}
                  onValueChange={(selectedValue) =>
                    setTranslationLayout(selectedValue as ShelfExportTranslation['layout'])
                  }
                >
                  <StudioOption value="interleaved">{t('译文在句子下方')}</StudioOption>
                  <StudioOption value="columns" disabled={layout === 'passage'}>
                    {t('中英左右两栏')}
                    {layout === 'passage' ? t('（需一句一行）') : ''}
                  </StudioOption>
                </StudioSelect>
              </label>
              <label className="field-label">
                {t('缺少译文时')}
                <StudioSelect
                  value={translationMissing}
                  disabled={translationInclude === 'none'}
                  onValueChange={(selectedValue) =>
                    setTranslationMissing(selectedValue as ShelfExportTranslation['missing'])
                  }
                >
                  <StudioOption value="model">{t('用 AI 补全并保存')}</StudioOption>
                  <StudioOption value="blank">{t('留空')}</StudioOption>
                </StudioSelect>
              </label>
            </div>
            <small className="shelf-export__fieldset-note">
              {translationInclude === 'handout'
                ? t('听写页带译文相当于提示，适合入门练习。')
                : t('译文来自材料页的“中文翻译”：双语字幕识别结果、AI 翻译或手动填写。')}
            </small>
          </fieldset>
        </section>

        <section className="shelf-export__plan" aria-label={t('导出预览')} aria-live="polite">
          <h3>{t('导出内容')}</h3>
          {planState === 'pending' ? (
            <p className="shelf-export__pending">
              {t('已选 {0} 个单元，约 {1} 分钟学习量', undefined, [
                selectedUnits.length,
                localMinutes,
              ])}
              {localParts != null ? t('，按当前设置共 {0} 次听写', undefined, [localParts]) : ''}
              {t('。后端尚未提供导出（FE-02），预览和导出会在接口完成后可用。')}
            </p>
          ) : planState === 'error' ? (
            <p className="inline-error">{t(planError)}</p>
          ) : plan ? (
            <>
              <p className="shelf-export__summary">
                {t('共 ')}
                <strong>{parts.length}</strong> {splitKind === 'daily' ? t('天') : t('次听写')} ·
                {withAudio ? (
                  <>
                    {t('音频合计 ')}
                    <strong>{formatDuration(plan.totalAudioMs)}</strong>
                  </>
                ) : null}
                {plan.skipped.length
                  ? t(' · 跳过 {0} 个单元', undefined, [plan.skipped.length])
                  : ''}
                {planState === 'loading' ? <LoaderCircle className="spin" size={13} /> : null}
              </p>
              {plan.translation?.missingCount ? (
                <p className="shelf-export__warning">
                  {t('{0} 句还没有中文翻译，', undefined, [plan.translation.missingCount])}
                  {translationMissing === 'blank'
                    ? t('将留空。')
                    : plan.translation.modelConfigured
                      ? t('导出时会用 AI 补全并保存到材料。')
                      : t('文字模型尚未配置，这些句子将留空。')}
                </p>
              ) : null}
              {plan.warnings.length ? (
                <p className="shelf-export__warning">
                  {plan.warnings.map((warning) => t(warning)).join(t('；', ' · '))}
                </p>
              ) : null}
              <ol className="shelf-export__parts">
                {(showAllParts ? parts : parts.slice(0, visibleParts)).map((part) => (
                  <li key={part.index}>
                    <span className="shelf-export__part-index">{part.index}</span>
                    <span className="shelf-export__part-title">
                      {partSections(part) ? <small>{partSections(part)}</small> : null}
                      {part.title}
                    </span>
                    <span>
                      {part.mode === 'cloze'
                        ? t('{0} 空', undefined, [part.blankCount])
                        : t('整句')}
                    </span>
                    <span>{t('{0} 句', undefined, [part.sentenceCount])}</span>
                    {translationInclude !== 'none' ? (
                      <span
                        className={
                          part.translatedCount < part.sentenceCount ? 'shelf-export__missing' : ''
                        }
                        data-tooltip={t('已有中文翻译的句数')}
                      >
                        {t('译 {0}/{1}', undefined, [part.translatedCount, part.sentenceCount])}
                      </span>
                    ) : null}
                    {withAudio ? (
                      <>
                        <span>{formatDuration(part.audioDurationMs)}</span>
                        <code>{part.audioFileName}</code>
                      </>
                    ) : null}
                  </li>
                ))}
              </ol>
              {parts.length > visibleParts ? (
                <button
                  type="button"
                  className="text-link"
                  onClick={() => setShowAllParts((value) => !value)}
                >
                  {showAllParts ? t('收起') : t('显示全部 {0} 次', undefined, [parts.length])}
                </button>
              ) : null}
              {plan.skipped.length ? (
                <details className="shelf-export__skipped">
                  <StudioSummary>{t('跳过的单元')}</StudioSummary>
                  <ul>
                    {plan.skipped.map((entry) => (
                      <li key={entry.entryId}>
                        {t('{0}：{1}', '{0}: {1}', [entry.title, t(entry.reason)])}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </>
          ) : planState === 'loading' ? (
            <p>
              <LoaderCircle className="spin" size={13} />
              {t(' 正在计算导出内容…')}
            </p>
          ) : (
            <p>{t('选择要导出的单元。')}</p>
          )}
          <p className="shelf-export__layout">
            {t('导出为一个 ZIP：讲义文档（')}
            {splitKind === 'daily' ? t('每天一节，下分章节和单元') : t('每次听写一节')}
            {withAudio
              ? t('，标明对应音频文件和时长）、audio/ 文件夹（按编号命名的 MP3），以及')
              : t('），以及')}
            {answers === 'separate'
              ? t('单独的答案文档')
              : answers === 'appendix'
                ? t('文末按节排列的答案')
                : t('每次听写后的答案')}
            {t('。', '.')}
          </p>
        </section>
      </div>
    </PreviewDialog>
  );
}

/** Past and running exports of one shelf, with download links. */
export function ShelfExportList({
  shelfId,
  refreshToken,
}: {
  shelfId: string;
  refreshToken: number;
}) {
  const { locale, t } = useLanguage();
  const [records, setRecords] = useState<ShelfExportRecord[] | null>(null);
  const [tasks, setTasks] = useState<Record<string, TaskSummary>>({});
  const [error, setError] = useState('');
  const loading = useRef(false);

  async function load() {
    if (loading.current) return;
    loading.current = true;
    try {
      const next = await shelfExportApi.list(shelfId);
      setRecords(next);
      setError('');
      const active = next.filter(
        (record) => record.status === 'queued' || record.status === 'running',
      );
      const progress = await Promise.all(
        active.map((record) => taskApi.getSummary(record.jobId).catch(() => null)),
      );
      setTasks(
        Object.fromEntries(
          progress.flatMap((task, index) => (task ? [[active[index]!.id, task]] : [])),
        ),
      );
    } catch (reason) {
      if (reason instanceof BackendPendingError) setRecords([]);
      else setError(reason instanceof Error ? reason.message : '导出记录读取失败');
    } finally {
      loading.current = false;
    }
  }

  useEffect(() => {
    void load();
  }, [shelfId, refreshToken]);

  const active = records?.some(
    (record) => record.status === 'queued' || record.status === 'running',
  );
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => void load(), 2500);
    return () => window.clearInterval(timer);
  }, [active, shelfId]);

  async function remove(record: ShelfExportRecord) {
    if (
      !(await confirmAction(
        '删除导出文件「' + (record.fileName || record.title) + '」？学习记录不受影响。',
      ))
    )
      return;
    try {
      await shelfExportApi.remove(record.id);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '删除失败');
    }
  }

  if (error) return <p className="inline-error">{t(error)}</p>;
  if (!records?.length) return null;
  return (
    <section className="shelf-export-list" aria-label={t('导出记录')}>
      <h2>{t('导出记录')}</h2>
      <ul>
        {records.map((record) => {
          const task = tasks[record.id];
          return (
            <li key={record.id} className={'is-' + record.status}>
              <div className="shelf-export-list__main">
                <strong>{record.title}</strong>
                <small>
                  {t('{0} · {1} 次听写 · {2}', undefined, [
                    t(exportStatus[record.status]),
                    record.partCount,
                    formatDate(record.createdAt, { hour: '2-digit', minute: '2-digit' }, locale),
                  ])}
                  {record.sizeBytes ? ' · ' + formatSize(record.sizeBytes) : ''}
                </small>
                {record.error ? <small className="inline-error">{t(record.error)}</small> : null}
                {task ? <small className="shelf-export-list__step">{taskStep(task)}</small> : null}
              </div>
              <div className="shelf-export-list__actions">
                {record.status === 'succeeded' ? (
                  <PlatformDownloadLink
                    className="button button--outline button--small"
                    href={exportDownloadUrl(record.id)}
                    filename={record.fileName ?? undefined}
                  >
                    <Download size={14} />
                    {t('下载')}
                  </PlatformDownloadLink>
                ) : record.status === 'queued' || record.status === 'running' ? (
                  <LoaderCircle className="spin" size={16} aria-label={t('正在导出')} />
                ) : null}
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t('删除导出 {0}', undefined, [record.title])}
                  data-tooltip={t('删除导出文件')}
                  onClick={() => void remove(record)}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
