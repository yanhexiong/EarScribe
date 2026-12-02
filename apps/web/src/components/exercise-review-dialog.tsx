import { StudioSelect, StudioOption } from './studio-select';
import { useCopy } from '../i18n/context';
import {
  countWords,
  clozeStageIssues,
  type Blank,
  type ExerciseVersion,
  type MaterialDetail,
} from '@listening/contracts';
import { ChevronLeft, ChevronRight, ExternalLink, LoaderCircle, Plus, Save } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../api/context';
import { BlankWordSlots } from './BlankWordSlots';
import { PreviewDialog } from './preview-dialog';
import { WordClozePicker, type SelectedWordRange } from './word-cloze-picker';
import './exercise-review-dialog.css';

type EditableBlank = Blank & { localKey: string };

interface LoadedExercise {
  version: ExerciseVersion;
  blanks: Blank[];
  material: MaterialDetail;
}

export function ExerciseReviewDialog({
  materialId,
  exerciseId,
  onClose,
  onSaved,
}: {
  materialId: string;
  exerciseId: string;
  onClose: () => void;
  onSaved: (exerciseVersionId: string) => void;
}) {
  const t = useCopy();
  const api = useApi();
  const identity = `${materialId}\u0000${exerciseId}`;
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const requestSequence = useRef(0);
  const localKeySequence = useRef(0);
  const [data, setData] = useState<LoadedExercise | null>(null);
  const [blanks, setBlanks] = useState<EditableBlank[]>([]);
  const [selectedSegmentId, setSelectedSegmentId] = useState('');
  const [variantInputs, setVariantInputs] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const readinessIssue = data
    ? clozeStageIssues(data.material.material, data.material.revision, data.material.segments)[0]
    : undefined;

  useEffect(() => {
    const requestId = ++requestSequence.current;
    let active = true;
    setLoading(true);
    setSaving(false);
    setError('');
    setNotice('');
    setData(null);
    setBlanks([]);
    setVariantInputs({});
    setSelectedSegmentId('');
    setDirty(false);

    void (async () => {
      try {
        const exercise = await api.getExercise(exerciseId);
        if (!active || requestSequence.current !== requestId || identityRef.current !== identity)
          return;
        const material = await api.getMaterial(
          materialId,
          exercise.exerciseVersion.materialRevisionId,
        );
        if (!active || requestSequence.current !== requestId || identityRef.current !== identity)
          return;
        if (material.material.id !== materialId) throw new Error('材料与练习不匹配。');
        if (material.revision?.id !== exercise.exerciseVersion.materialRevisionId)
          throw new Error('练习所对应的原文版本无法载入。');

        setData({
          version: exercise.exerciseVersion,
          blanks: exercise.blanks,
          material,
        });
        setBlanks(exercise.blanks.map((blank) => ({ ...blank, localKey: blank.id })));
        const blankedSegmentIds = new Set(exercise.blanks.map((blank) => blank.segmentId));
        setSelectedSegmentId(
          material.segments.find(
            (segment) =>
              blankedSegmentIds.has(segment.id) &&
              !segment.metadata &&
              !segment.excludedFromExercises,
          )?.id ??
            material.segments.find((segment) => !segment.metadata && !segment.excludedFromExercises)
              ?.id ??
            '',
        );
      } catch (reason) {
        if (active && requestSequence.current === requestId && identityRef.current === identity)
          setError(reason instanceof Error ? reason.message : '挖空练习无法载入。');
      } finally {
        if (active && requestSequence.current === requestId && identityRef.current === identity)
          setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [api, exerciseId, identity, materialId]);

  const segments = useMemo(() => {
    if (!data) return [];
    return data.material.segments
      .filter((segment) => !segment.metadata && !segment.excludedFromExercises)
      .sort((left, right) => left.ordinal - right.ordinal);
  }, [data]);
  const selectedSegment = segments.find((segment) => segment.id === selectedSegmentId) ?? null;
  const selectedBlanks = selectedSegment
    ? blanks
        .filter((blank) => blank.segmentId === selectedSegment.id)
        .sort((left, right) => left.startOffset - right.startOffset)
    : [];
  const selectedIndex = selectedSegment
    ? segments.findIndex((segment) => segment.id === selectedSegment.id)
    : -1;
  const editorHrefs =
    data && selectedSegment
      ? {
          transcript: `/materials/${encodeURIComponent(materialId)}/edit?${new URLSearchParams({
            step: 'transcript',
            exercise: data.version.id,
            revision: data.version.materialRevisionId,
            segment: selectedSegment.id,
          }).toString()}`,
          cloze: `/materials/${encodeURIComponent(materialId)}/edit?${new URLSearchParams({
            step: 'cloze',
            clozeView: 'edit',
            clozeTab: 'manual',
            exercise: data.version.id,
            revision: data.version.materialRevisionId,
            segment: selectedSegment.id,
          }).toString()}`,
        }
      : null;

  function addBlanks(ranges: SelectedWordRange[]) {
    if (!selectedSegment || readinessIssue) return;
    const additions: EditableBlank[] = ranges.map((range) => ({
      id: `local-${++localKeySequence.current}`,
      localKey: `local-${localKeySequence.current}`,
      exerciseVersionId: data?.version.id ?? exerciseId,
      segmentId: selectedSegment.id,
      startOffset: range.startOffset,
      endOffset: range.endOffset,
      answer: range.answer,
      acceptedAnswers: [],
      targetLemma: null,
      partOfSpeechHint: 'unknown',
      metadataSource: 'user',
    }));
    setBlanks((current) => [...current, ...additions].sort(compareBlanks));
    setDirty(true);
    setNotice('');
  }

  function removeBlank(localKey: string) {
    setBlanks((current) => current.filter((blank) => blank.localKey !== localKey));
    setDirty(true);
    setNotice('');
  }

  function addAcceptedAnswers(blank: EditableBlank) {
    const additions = (variantInputs[blank.localKey] ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    if (!additions.length) return;
    setBlanks((current) =>
      current.map((item) =>
        item.localKey === blank.localKey
          ? {
              ...item,
              acceptedAnswers: Array.from(new Set([...item.acceptedAnswers, ...additions])),
            }
          : item,
      ),
    );
    setVariantInputs((current) => ({ ...current, [blank.localKey]: '' }));
    setDirty(true);
    setNotice('');
  }

  function handleVariantKeyDown(event: KeyboardEvent<HTMLInputElement>, blank: EditableBlank) {
    if (event.key === 'Enter') {
      event.preventDefault();
      addAcceptedAnswers(blank);
    }
  }

  async function saveChanges() {
    if (!data || !dirty || saving || readinessIssue) return;
    if (blanks.length === 0) {
      setError('练习至少需要保留一个挖空，当前修改尚未保存。');
      return;
    }

    const startedFor = identity;
    const requestId = ++requestSequence.current;
    const segmentsWithBlanks = new Set(blanks.map((blank) => blank.segmentId));
    const segmentIds = segments
      .filter((segment) => segmentsWithBlanks.has(segment.id))
      .map((segment) => segment.id);
    const blankInputs = blanks.map((blank) => ({
      segmentId: blank.segmentId,
      startOffset: blank.startOffset,
      endOffset: blank.endOffset,
      answer: blank.answer,
      acceptedAnswers: blank.acceptedAnswers,
      metadataSource: blank.metadataSource,
      targetLemma: blank.targetLemma,
      partOfSpeechHint: blank.partOfSpeechHint,
    }));
    setSaving(true);
    setError('');
    setNotice('');

    try {
      let savedVersion: ExerciseVersion;
      let savedBlanks: Blank[];
      if (data.version.status === 'ready' || data.version.status === 'archived') {
        const created = await api.createExercise({
          materialId,
          materialRevisionId: data.version.materialRevisionId,
          title: data.version.title,
          mode: data.version.mode,
          segmentIds,
          blanks: blankInputs,
          generationSettings: data.version.generationSettings,
          status: 'draft',
        });
        savedVersion = created.exerciseVersion;
        savedBlanks = created.blanks;
      } else {
        const updated = await api.updateExercise(data.version.id, data.version.version, {
          materialRevisionId: data.version.materialRevisionId,
          title: data.version.title,
          mode: data.version.mode,
          segmentIds,
          blanks: blankInputs,
          generationSettings: data.version.generationSettings,
          status: data.version.status === 'needs_review' ? 'needs_review' : 'draft',
        });
        savedVersion = updated.exerciseVersion;
        savedBlanks = updated.blanks;
      }

      if (identityRef.current !== startedFor || requestSequence.current !== requestId) return;
      setData((current) =>
        current ? { ...current, version: savedVersion, blanks: savedBlanks } : current,
      );
      setBlanks(savedBlanks.map((blank) => ({ ...blank, localKey: blank.id })));
      setVariantInputs({});
      setDirty(false);
      setNotice('挖空微调已保存。');
      onSaved(savedVersion.id);
    } catch (reason) {
      if (identityRef.current === startedFor && requestSequence.current === requestId)
        setError(reason instanceof Error ? reason.message : '保存挖空微调失败。');
    } finally {
      if (identityRef.current === startedFor && requestSequence.current === requestId)
        setSaving(false);
    }
  }

  const actions = (
    <>
      <button className="button button--outline" type="button" onClick={onClose} disabled={saving}>
        {t('关闭')}
      </button>
      <button
        className="button button--primary"
        type="button"
        onClick={() => void saveChanges()}
        disabled={!data || !dirty || saving || Boolean(readinessIssue) || blanks.length === 0}
      >
        {saving ? <LoaderCircle size={16} className="spin" /> : <Save size={16} />}
        {saving ? t('正在保存') : t('保存微调')}
      </button>
    </>
  );

  return (
    <PreviewDialog title={t('挖空预览与微调')} onClose={onClose} actions={actions} busy={saving}>
      <div className="exercise-review-dialog">
        {loading ? (
          <p className="exercise-review-dialog__state" role="status">
            <LoaderCircle size={17} className="spin" />
            {t(' 正在载入挖空练习…')}
          </p>
        ) : null}
        {error ? (
          <p
            className="exercise-review-dialog__message exercise-review-dialog__message--error"
            role="alert"
          >
            {t(error)}
          </p>
        ) : null}
        {notice ? (
          <p className="exercise-review-dialog__message" role="status">
            {t(notice)}
          </p>
        ) : null}
        {readinessIssue ? (
          <p className="exercise-review-dialog__message" role="status">
            {t('挖空微调前请先完成文稿与音频校对：{0} ', undefined, [readinessIssue.message])}
            <Link
              to={`/materials/${materialId}/edit?step=transcript&revision=${data!.version.materialRevisionId}${readinessIssue.segmentId ? '&segment=' + readinessIssue.segmentId : ''}`}
              onClick={onClose}
            >
              {t('前往校对')}
            </Link>
          </p>
        ) : null}
        {!loading && data && segments.length === 0 ? (
          <p className="exercise-review-dialog__message" role="status">
            {t('当前练习没有可预览的句子。')}
          </p>
        ) : null}
        {data && segments.length > 0 && selectedSegment ? (
          <>
            <div className="exercise-review-dialog__summary">
              <span>
                {data.material.material.title} · {data.version.title}
              </span>
              <span>
                {t('共 {0} 句 · {1} 处挖空 · {2} 个隐藏词', undefined, [
                  segments.length,
                  blanks.length,
                  blanks.reduce((total, blank) => total + countWords(blank.answer), 0),
                ])}
              </span>
              {dirty ? (
                <span className="exercise-review-dialog__unsaved">{t('有未保存的微调')}</span>
              ) : null}
            </div>
            <nav className="exercise-review-dialog__navigation" aria-label={t('句子导航')}>
              <button
                className="button button--outline button--small"
                type="button"
                onClick={() => setSelectedSegmentId(segments[selectedIndex - 1]!.id)}
                disabled={saving || selectedIndex <= 0}
                aria-label={t('上一句')}
              >
                <ChevronLeft size={16} />
                {t(' 上一句')}
              </button>
              <label>
                <span>{t('句子')}</span>
                <StudioSelect
                  value={selectedSegment.id}
                  onValueChange={(selectedValue) => setSelectedSegmentId(selectedValue)}
                  aria-label={t('选择句子')}
                  disabled={saving}
                >
                  {segments.map((segment, index) => (
                    <StudioOption key={segment.id} value={segment.id}>
                      {t('第 {0} 句 · {1}', 'Sentence {0} · {1}', [
                        index + 1,
                        segment.text.slice(0, 48),
                      ])}
                      {segment.text.length > 48 ? '…' : ''}
                    </StudioOption>
                  ))}
                </StudioSelect>
              </label>
              <button
                className="button button--outline button--small"
                type="button"
                onClick={() => setSelectedSegmentId(segments[selectedIndex + 1]!.id)}
                disabled={saving || selectedIndex < 0 || selectedIndex >= segments.length - 1}
                aria-label={t('下一句')}
              >
                {t('下一句 ')}
                <ChevronRight size={16} />
              </button>
              {editorHrefs ? (
                <Link
                  className="button button--quiet button--small"
                  to={editorHrefs.transcript}
                  aria-disabled={saving}
                  onClick={(event) => {
                    if (saving) event.preventDefault();
                    else onClose();
                  }}
                >
                  <ExternalLink size={15} />
                  {t(' 修改文稿／定位')}
                </Link>
              ) : null}
              {editorHrefs ? (
                <Link
                  className="button button--quiet button--small"
                  to={editorHrefs.cloze}
                  aria-disabled={saving}
                  onClick={(event) => {
                    if (saving) event.preventDefault();
                    else onClose();
                  }}
                >
                  <ExternalLink size={15} />
                  {t(' 修改挖空')}
                </Link>
              ) : null}
            </nav>

            <section className="exercise-review-dialog__sentence" aria-label={t('当前句挖空编辑')}>
              <div className="exercise-review-dialog__sentence-heading">
                <h3>{t('第 {0} 句', undefined, [selectedIndex + 1])}</h3>
                <span>{t('{0} 处挖空', undefined, [selectedBlanks.length])}</span>
              </div>
              <div className="exercise-review-dialog__preview" aria-label={t('挖空预览')}>
                <ClozePreview text={selectedSegment.text} blanks={selectedBlanks} />
              </div>
              <WordClozePicker
                key={selectedSegment.id + ':' + selectedSegment.text}
                text={selectedSegment.text}
                blanks={selectedBlanks}
                disabled={saving || Boolean(readinessIssue)}
                onAdd={addBlanks}
              />
              <div className="exercise-review-dialog__blank-list" aria-label={t('挖空和答案变体')}>
                <h4>{t('本句挖空')}</h4>
                {selectedBlanks.length ? (
                  selectedBlanks.map((blank) => (
                    <div className="exercise-review-dialog__blank" key={blank.localKey}>
                      <div className="exercise-review-dialog__blank-heading">
                        <strong>{blank.answer}</strong>
                        <button
                          className="button button--quiet button--small"
                          type="button"
                          onClick={() => removeBlank(blank.localKey)}
                          disabled={saving || Boolean(readinessIssue)}
                        >
                          {t('移除挖空')}
                        </button>
                      </div>
                      <div className="exercise-review-dialog__variant-entry">
                        <input
                          value={variantInputs[blank.localKey] ?? ''}
                          onChange={(event) =>
                            setVariantInputs((current) => ({
                              ...current,
                              [blank.localKey]: event.target.value,
                            }))
                          }
                          onKeyDown={(event) => handleVariantKeyDown(event, blank)}
                          placeholder={t('添加可接受答案，用逗号分隔')}
                          aria-label={t('为 {0} 添加可接受答案', undefined, [blank.answer])}
                          disabled={saving || Boolean(readinessIssue)}
                        />
                        <button
                          className="button button--outline button--small"
                          type="button"
                          onClick={() => addAcceptedAnswers(blank)}
                          disabled={
                            saving ||
                            Boolean(readinessIssue) ||
                            !(variantInputs[blank.localKey] ?? '').trim()
                          }
                          aria-label={t('添加 {0} 的答案变体', undefined, [blank.answer])}
                        >
                          <Plus size={15} />
                          {t(' 添加')}
                        </button>
                      </div>
                      {blank.acceptedAnswers.length ? (
                        <ul className="exercise-review-dialog__variants">
                          {blank.acceptedAnswers.map((answer) => (
                            <li key={answer}>
                              <span>{answer}</span>
                              <button
                                type="button"
                                className="exercise-review-dialog__remove-variant"
                                aria-label={t('移除答案变体 {0}', undefined, [answer])}
                                disabled={saving || Boolean(readinessIssue)}
                                onClick={() => {
                                  setBlanks((current) =>
                                    current.map((item) =>
                                      item.localKey === blank.localKey
                                        ? {
                                            ...item,
                                            acceptedAnswers: item.acceptedAnswers.filter(
                                              (value) => value !== answer,
                                            ),
                                          }
                                        : item,
                                    ),
                                  );
                                  setDirty(true);
                                  setNotice('');
                                }}
                              >
                                {t('移除')}
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="exercise-review-dialog__no-variants">
                          {t('没有其他可接受答案')}
                        </p>
                      )}
                    </div>
                  ))
                ) : (
                  <p className="exercise-review-dialog__no-variants">{t('本句还没有挖空。')}</p>
                )}
              </div>
            </section>
          </>
        ) : null}
        {blanks.length === 0 && dirty ? (
          <p
            className="exercise-review-dialog__message exercise-review-dialog__message--error"
            role="status"
          >
            {t('当前版本至少需要一个挖空才能保存，请添加一个挖空或关闭窗口放弃本次修改。')}
          </p>
        ) : null}
      </div>
    </PreviewDialog>
  );
}

function ClozePreview({ text, blanks }: { text: string; blanks: readonly Blank[] }) {
  let cursor = 0;
  const parts: ReactNode[] = [];
  for (const blank of [...blanks].sort((left, right) => left.startOffset - right.startOffset)) {
    parts.push(text.slice(cursor, blank.startOffset));
    const wordCount = Math.max(1, countWords(blank.answer));
    parts.push(
      <BlankWordSlots
        key={`${blank.startOffset}:${blank.endOffset}`}
        wordCount={wordCount}
        className="blank-word-slots--preview"
        accessibleLabel={`挖空位置，共 ${wordCount} 个词`}
      />,
    );
    cursor = blank.endOffset;
  }
  parts.push(text.slice(cursor));
  return <>{parts}</>;
}

function compareBlanks(left: EditableBlank, right: EditableBlank) {
  return left.segmentId.localeCompare(right.segmentId) || left.startOffset - right.startOffset;
}
