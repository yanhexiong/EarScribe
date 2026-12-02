import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import type {
  StudyCalendarCounts,
  StudyCalendarDay,
  StudyCalendarMonth,
} from '@listening/contracts';
import { useApi } from '../api/context';
import { isDerivedRebuilding } from '../api/http-api';
import { useLanguage } from '../i18n/context';
import { useDerivedRebuildRefresh } from '../lib/use-derived-rebuild-refresh';
import { ErrorState, LoadingState } from './feedback';
import './study-calendar.css';

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function browserCalendarDate(date = new Date()) {
  return [
    String(date.getFullYear()).padStart(4, '0'),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

function dateValue(day: string) {
  return new Date(day + 'T12:00:00Z');
}

function moveDay(day: string, offset: number) {
  const value = dateValue(day);
  value.setUTCDate(value.getUTCDate() + offset);
  return value.toISOString().slice(0, 10);
}

function moveMonth(month: string, offset: number) {
  const value = dateValue(month + '-01');
  value.setUTCMonth(value.getUTCMonth() + offset);
  return value.toISOString().slice(0, 7);
}

function monthDays(month: string, firstWeekday: number) {
  const first = month + '-01';
  const leadingDays = (dateValue(first).getUTCDay() + 7 - firstWeekday) % 7;
  const length = dateValue(moveDay(moveMonth(month, 1) + '-01', -1)).getUTCDate();
  return Array.from({ length: Math.ceil((leadingDays + length) / 7) * 7 }, (_, index) =>
    moveDay(first, index - leadingDays),
  );
}

function hasActivity(day?: StudyCalendarCounts) {
  return Boolean(
    day &&
    (day.dictationCount ||
      day.reviewCount ||
      day.errorCount ||
      day.masteryCount ||
      day.completedTaskCount),
  );
}

export function StudyCalendarTrigger({ date, className }: { date?: string; className?: string }) {
  const { locale, t } = useLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const dialogId = useId();
  const [opened, setOpened] = useState(false);
  const [initialDay, setInitialDay] = useState(date ?? browserCalendarDate());
  const displayed = date ?? browserCalendarDate();
  const dateLabel = new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(dateValue(displayed));

  function show() {
    setInitialDay(date ?? browserCalendarDate());
    setOpened(true);
    dialog.current?.showModal();
  }

  function close() {
    dialog.current?.close();
  }

  return (
    <>
      <button
        type="button"
        className={['study-calendar-trigger', className].filter(Boolean).join(' ')}
        ref={trigger}
        aria-label={t('学习日历', 'Study calendar') + ' · ' + dateLabel}
        aria-haspopup="dialog"
        aria-expanded={opened}
        aria-controls={dialogId}
        onClick={show}
      >
        <CalendarDays size={17} aria-hidden="true" />
        <time dateTime={displayed}>{dateLabel}</time>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      <dialog
        className="study-calendar"
        ref={dialog}
        id={dialogId}
        aria-labelledby={titleId}
        onClose={() => {
          setOpened(false);
          trigger.current?.focus();
        }}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return;
          const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
          if (
            event.clientX < left ||
            event.clientX > right ||
            event.clientY < top ||
            event.clientY > bottom
          )
            close();
        }}
      >
        <div className="study-calendar__heading">
          <h2 id={titleId}>{t('学习日历', 'Study calendar')}</h2>
          <button
            type="button"
            className="study-calendar__icon-button"
            onClick={close}
            aria-label={t('关闭日历', 'Close calendar')}
            autoFocus
          >
            <X size={19} aria-hidden="true" />
          </button>
        </div>
        {opened ? <CalendarContent initialDay={initialDay} onNavigate={close} /> : null}
      </dialog>
    </>
  );
}

type Result<T> = { key: string; value: T } | { key: string; error: string; rebuilding: boolean };

function CalendarContent({
  initialDay,
  onNavigate,
}: {
  initialDay: string;
  onNavigate: () => void;
}) {
  const { locale, t } = useLanguage();
  const api = useApi();
  const [month, setMonth] = useState(initialDay.slice(0, 7));
  const [selected, setSelected] = useState(initialDay);
  const [focused, setFocused] = useState(initialDay);
  const [monthResult, setMonthResult] = useState<Result<StudyCalendarMonth>>();
  const [detailResult, setDetailResult] = useState<Result<StudyCalendarDay>>();
  const [monthRetry, retryMonth] = useState(0);
  const [detailRetry, retryDetail] = useState(0);
  const dayButtons = useRef(new Map<string, HTMLButtonElement>());
  const focusRequested = useRef(false);
  const id = useId();
  const today = browserCalendarDate();
  const firstWeekday = locale === 'en' ? 0 : 1;

  useEffect(() => {
    const abort = new AbortController();
    api.getStudyCalendarMonth(month, timeZone, abort.signal).then(
      (value) => {
        if (!abort.signal.aborted) setMonthResult({ key: month, value });
      },
      (reason: unknown) => {
        if (!abort.signal.aborted)
          setMonthResult({
            key: month,
            error: '月份记录暂时无法加载',
            rebuilding: isDerivedRebuilding(reason),
          });
      },
    );
    return () => abort.abort();
  }, [api, month, monthRetry]);

  useEffect(() => {
    const abort = new AbortController();
    api.getStudyCalendarDay(selected, timeZone, abort.signal).then(
      (value) => {
        if (!abort.signal.aborted) setDetailResult({ key: selected, value });
      },
      (reason: unknown) => {
        if (!abort.signal.aborted)
          setDetailResult({
            key: selected,
            error: '当天记录暂时无法加载',
            rebuilding: isDerivedRebuilding(reason),
          });
      },
    );
    return () => abort.abort();
  }, [api, selected, detailRetry]);

  useEffect(() => {
    if (!focusRequested.current) return;
    dayButtons.current.get(focused)?.focus();
    focusRequested.current = false;
  }, [focused, month]);

  const monthData = monthResult?.key === month ? monthResult : undefined;
  const detail = detailResult?.key === selected ? detailResult : undefined;
  const reloadMonth = useCallback(() => {
    setMonthResult(undefined);
    retryMonth((value) => value + 1);
  }, []);
  const reloadDetail = useCallback(() => {
    setDetailResult(undefined);
    retryDetail((value) => value + 1);
  }, []);
  const rebuildingMonth = Boolean(monthData && 'error' in monthData && monthData.rebuilding);
  const rebuildingDay = Boolean(detail && 'error' in detail && detail.rebuilding);
  useDerivedRebuildRefresh(reloadMonth, rebuildingMonth, !monthData);
  useDerivedRebuildRefresh(reloadDetail, rebuildingDay, !detail);
  const rebuildingLabel = t('正在整理学习记录', 'Rebuilding study history');
  const counts = new Map(
    monthData && 'value' in monthData ? monthData.value.days.map((day) => [day.date, day]) : [],
  );
  const fullDate = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' });
  const weekdays = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const monthFormat = new Intl.DateTimeFormat(locale, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

  function select(day: string) {
    setMonth(day.slice(0, 7));
    setSelected(day);
    setFocused(day);
  }

  function changeMonth(offset: number) {
    const next = moveMonth(month, offset);
    setMonth(next);
    setFocused(next + '-01');
  }

  function navigateDay(event: KeyboardEvent<HTMLButtonElement>, date: string) {
    const offsets: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
    };
    const key = event.key;
    let next: string;
    if (key in offsets) next = moveDay(date, offsets[key]);
    else if (key === 'Home' || key === 'End') {
      const weekday = (dateValue(date).getUTCDay() + 7 - firstWeekday) % 7;
      next = moveDay(date, key === 'Home' ? -weekday : 6 - weekday);
    } else if (key === 'PageUp' || key === 'PageDown') {
      const nextMonth = moveMonth(date.slice(0, 7), key === 'PageUp' ? -1 : 1);
      const lastDay = moveDay(moveMonth(nextMonth, 1) + '-01', -1).slice(8);
      next = nextMonth + '-' + String(Math.min(+date.slice(8), +lastDay)).padStart(2, '0');
    } else return;
    event.preventDefault();
    focusRequested.current = true;
    setMonth(next.slice(0, 7));
    setFocused(next);
  }

  return (
    <div className="study-calendar__body">
      <div className="study-calendar__picker">
        <div className="study-calendar__month">
          <button
            type="button"
            className="study-calendar__icon-button"
            onClick={() => changeMonth(-1)}
            aria-label={t('上个月', 'Previous month')}
          >
            <ChevronLeft size={18} aria-hidden="true" />
          </button>
          <h3 aria-live="polite">{monthFormat.format(dateValue(month + '-01'))}</h3>
          <button
            type="button"
            className="study-calendar__icon-button"
            onClick={() => changeMonth(1)}
            aria-label={t('下个月', 'Next month')}
          >
            <ChevronRight size={18} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="button button--outline button--small"
            onClick={() => select(browserCalendarDate())}
          >
            {t('今天', 'Today')}
          </button>
        </div>
        <div className="study-calendar__grid" aria-busy={!monthData || rebuildingMonth}>
          {Array.from({ length: 7 }, (_, index) => (
            <span key={index} className="study-calendar__weekday">
              {weekdays.format(dateValue(moveDay('2023-12-31', index + firstWeekday)))}
            </span>
          ))}
          {monthDays(month, firstWeekday).map((date) => {
            const count = counts.get(date);
            const active = hasActivity(count);
            const descriptionId = id + '-' + date;
            return (
              <div className="study-calendar__day-wrap" key={date}>
                <button
                  className="study-calendar__day"
                  type="button"
                  tabIndex={focused === date ? 0 : -1}
                  ref={(element) => {
                    if (element) dayButtons.current.set(date, element);
                    else dayButtons.current.delete(date);
                  }}
                  aria-label={fullDate.format(dateValue(date))}
                  aria-describedby={active ? descriptionId : undefined}
                  aria-current={date === today ? 'date' : undefined}
                  aria-pressed={date === selected}
                  data-adjacent={date.slice(0, 7) !== month || undefined}
                  onClick={() => select(date)}
                  onKeyDown={(event) => navigateDay(event, date)}
                >
                  <span>{Number(date.slice(8))}</span>
                  {active ? <i aria-hidden="true" /> : null}
                </button>
                {active && count ? (
                  <span className="visually-hidden" id={descriptionId}>
                    <CalendarCounts counts={count} />
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
        {rebuildingMonth ? (
          <p className="study-calendar__muted" role="status">
            {rebuildingLabel}
          </p>
        ) : monthData && 'error' in monthData ? (
          <ErrorState
            message={t(monthData.error, 'Could not load the month.')}
            onRetry={reloadMonth}
          />
        ) : null}
        <p className="study-calendar__legend">
          <i aria-hidden="true" />
          {t('有学习记录', 'Study activity')}
        </p>
      </div>
      <section className="study-calendar__detail" aria-label={t('当天学习记录', 'Day activity')}>
        <h3>
          <time dateTime={selected}>{fullDate.format(dateValue(selected))}</time>
        </h3>
        {rebuildingDay ? (
          <LoadingState label={rebuildingLabel} />
        ) : !detail ? (
          <LoadingState label={t('正在加载当天记录', 'Loading day activity')} />
        ) : 'error' in detail ? (
          <ErrorState
            message={t(detail.error, 'Could not load day activity.')}
            onRetry={reloadDetail}
          />
        ) : (
          <CalendarDetail day={detail.value} onNavigate={onNavigate} />
        )}
      </section>
    </div>
  );
}

function CalendarCounts({ counts }: { counts: StudyCalendarCounts }) {
  const { t } = useLanguage();
  const totals = [
    [counts.dictationCount, '{0} 次听写', '{0} dictation session', '{0} dictation sessions'],
    [counts.reviewCount, '{0} 项复习', '{0} review', '{0} reviews'],
    [counts.errorCount, '{0} 条错误记录', '{0} error record', '{0} error records'],
    [counts.masteryCount, '{0} 条掌握记录', '{0} mastery record', '{0} mastery records'],
    [counts.plannedTaskCount, '{0} 项计划', '{0} planned task', '{0} planned tasks'],
    [counts.completedTaskCount, '{0} 项计划已完成', '{0} completed task', '{0} completed tasks'],
  ] as const;
  return totals
    .filter(([value]) => value > 0)
    .map(([value, zh, singular, plural]) => t(zh, value === 1 ? singular : plural, [value]))
    .join(' · ');
}

function CalendarDetail({ day, onNavigate }: { day: StudyCalendarDay; onNavigate: () => void }) {
  const { locale, t } = useLanguage();
  const clock = new Intl.DateTimeFormat(locale, { timeStyle: 'short' });
  const percentage = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 });
  const dictationTotals = day.dictations.reduce(
    (total, record) => ({
      submitted: total.submitted + record.submittedBlankCount,
      correct: total.correct + record.correctBlankCount,
      wrong: total.wrong + record.wrongBlankCount,
    }),
    { submitted: 0, correct: 0, wrong: 0 },
  );
  const reviewRatings = {
    again: t('重来', 'Again'),
    hard: t('困难', 'Hard'),
    good: t('良好', 'Good'),
    easy: t('简单', 'Easy'),
  };
  const material = (id: string | null, title: string | null) =>
    id && title ? (
      <Link to={'/materials/' + encodeURIComponent(id)} onClick={onNavigate}>
        {title}
      </Link>
    ) : (
      title || t('未命名材料', 'Untitled material')
    );
  const session = (id: string) => '/sessions/' + encodeURIComponent(id);
  const review = (id: string) => '/reviews?cards=' + encodeURIComponent(id);
  const time = (at: string) => <time dateTime={at}>{clock.format(new Date(at))}</time>;
  const calendarDay = (at: string) => browserCalendarDate(new Date(at));
  if (!hasActivity(day.summary) && !day.summary.plannedTaskCount)
    return (
      <p className="study-calendar__muted">
        {t('这一天还没有学习记录。', 'No study activity on this day.')}
      </p>
    );

  const groups = [
    {
      title: t('听写', 'Dictation'),
      records: day.dictations.map((record) => (
        <li key={record.sessionId}>
          <div>
            {time(record.occurredAt)}{' '}
            <Link to={session(record.sessionId)} onClick={onNavigate}>
              {t('查看听写', 'View dictation')}
            </Link>
          </div>
          <div>
            {material(record.materialId, record.materialTitle)}
            {record.exerciseTitle && record.exerciseTitle !== record.materialTitle
              ? ' · ' + record.exerciseTitle
              : null}
          </div>
          <small>
            {record.accuracy !== null
              ? t(
                  '正确率 {0} · 答对 {1} / {2} 空 · 错 {3} 空',
                  '{0} accuracy · {1} / {2} blanks correct · {3} wrong',
                  [
                    percentage.format(record.accuracy),
                    record.correctBlankCount,
                    record.submittedBlankCount,
                    record.wrongBlankCount,
                  ],
                )
              : record.activity === 'completed'
                ? t('完成听写', 'Dictation completed')
                : t('开始听写', 'Dictation started')}
          </small>
        </li>
      )),
    },
    {
      title: t('复习', 'Reviews'),
      records: day.reviews.map((record) => (
        <li key={record.reviewAttemptId}>
          <div>
            {time(record.occurredAt)}{' '}
            <Link to={review(record.cardId)} onClick={onNavigate}>
              {record.target || t('查看复习', 'View review')}
            </Link>
          </div>
          {record.materialTitle ? (
            <div>{material(record.materialId, record.materialTitle)}</div>
          ) : null}
          <small>
            {record.answered
              ? record.isCorrect
                ? t('答对', 'Correct')
                : t('答错', 'Incorrect')
              : null}
            {record.answered && record.rating ? ' · ' : null}
            {record.rating ? reviewRatings[record.rating] : null}
          </small>
        </li>
      )),
    },
    {
      title: t('错误记录', 'Error records'),
      records: day.errors.map((record) => (
        <li key={record.observationId}>
          <div>
            {time(record.occurredAt)} <strong>{record.expectedAnswer}</strong> ·{' '}
            {t('提交：{0}', 'Submitted: {0}', [record.answer || t('空白', 'Blank')])}
          </div>
          <small>
            <Link
              to={record.sessionId ? session(record.sessionId) : '/errors'}
              onClick={onNavigate}
            >
              {record.sessionId
                ? t('查看听写', 'View dictation')
                : t('查看错误记录', 'View error log')}
            </Link>
          </small>
        </li>
      )),
    },
    {
      title: t('掌握记录', 'Mastery records'),
      records: day.mastery.map((record) => (
        <li key={record.id}>
          <div>
            {time(record.occurredAt)} <strong>{record.target}</strong> ·{' '}
            {record.source === 'dictation'
              ? t('独立答对', 'Independent success')
              : t('复习答对', 'Correct on review')}
          </div>
          {record.sessionId || record.cardId ? (
            <small>
              <Link
                to={record.sessionId ? session(record.sessionId) : review(record.cardId!)}
                onClick={onNavigate}
              >
                {record.sessionId ? t('查看听写', 'View dictation') : t('查看复习', 'View review')}
              </Link>
            </small>
          ) : null}
        </li>
      )),
    },
    {
      title: t('计划任务', 'Plan tasks'),
      records: day.planTasks.map((record) => {
        const completedToday = record.completedAt && calendarDay(record.completedAt) === day.date;
        const href = record.sessionId
          ? session(record.sessionId)
          : record.reviewCardId
            ? review(record.reviewCardId)
            : '/plan';
        const formattedDate = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
        const reviewPrefix = /^复习[：:]\s*/u;
        const title =
          record.kind === 'review' && reviewPrefix.test(record.title)
            ? t('复习：{0}', 'Review: {0}', [record.title.replace(reviewPrefix, '')])
            : record.title;
        return (
          <li key={record.id}>
            <div>
              {time(completedToday ? record.completedAt! : record.plannedAt)}{' '}
              <Link to={href} onClick={onNavigate}>
                {title}
              </Link>
            </div>
            <small>
              {t('{0} 分钟', '{0} min', [record.estimatedMinutes])} ·{' '}
              {completedToday
                ? t('已完成', 'Completed')
                : record.completedAt
                  ? t('完成于 {0}', 'Completed {0}', [
                      formattedDate.format(new Date(record.completedAt)),
                    ])
                  : t('已安排', 'Planned')}
            </small>
          </li>
        );
      }),
    },
  ];
  return (
    <>
      <div className="study-calendar__summary">
        <p>
          <CalendarCounts counts={day.summary} />
        </p>
        {dictationTotals.submitted > 0 ? (
          <p>
            {t(
              '听写正确率 {0} · 答对 {1} / {2} 空 · 错 {3} 空',
              'Dictation accuracy {0} · {1} / {2} blanks correct · {3} wrong',
              [
                percentage.format(dictationTotals.correct / dictationTotals.submitted),
                dictationTotals.correct,
                dictationTotals.submitted,
                dictationTotals.wrong,
              ],
            )}
          </p>
        ) : null}
      </div>
      {groups
        .filter((group) => group.records.length > 0)
        .map((group) => (
          <div className="study-calendar__group" key={group.title}>
            <h4>{group.title}</h4>
            <ul>{group.records}</ul>
          </div>
        ))}
    </>
  );
}
