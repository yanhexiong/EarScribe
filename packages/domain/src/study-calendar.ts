import type {
  StudyCalendarDay,
  StudyCalendarDictation,
  StudyCalendarError,
  StudyCalendarMastery,
  StudyCalendarMonth,
  StudyCalendarReview,
  StudyCalendarTask,
} from '@listening/contracts';
import { normalizeLexicalKey } from './text-normalization.js';

export interface StudyCalendarSource {
  dictations: Omit<StudyCalendarDictation, 'accuracy'>[];
  reviews: StudyCalendarReview[];
  errors: StudyCalendarError[];
  masteryCandidates: (StudyCalendarMastery & { contextKey: string | null })[];
  earlierErrors: { target: string; occurredAt: string; contextKey: string | null }[];
  planTasks: StudyCalendarTask[];
}

export function studyCalendarRange(period: string) {
  if (!/^\d{4}-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?$/.test(period)) return null;
  const isMonth = period.length === 7;
  const first = isMonth ? period + '-01' : period;
  const start = new Date(first + 'T00:00:00Z');
  if (!Number.isFinite(+start) || start.toISOString().slice(0, 10) !== first) return null;
  const end = new Date(start);
  if (isMonth) end.setUTCMonth(end.getUTCMonth() + 1);
  else end.setUTCDate(end.getUTCDate() + 1);

  // Every IANA UTC offset fits inside this envelope. Project the exact days after reading.
  const margin = 24 * 60 * 60 * 1000;
  return {
    first,
    end: end.toISOString().slice(0, 10),
    utcFrom: new Date(+start - margin).toISOString(),
    utcTo: new Date(+end + margin).toISOString(),
  };
}

export function studyCalendarDateFormatter(timeZone: string) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return (timestamp: string): string => {
    const parts = formatter.formatToParts(new Date(timestamp));
    const get = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((part) => part.type === type)?.value;
    return [get('year')?.padStart(4, '0'), get('month'), get('day')].join('-');
  };
}

export function aggregateStudyCalendarDay(
  source: StudyCalendarSource,
  date: string,
  localDate: (timestamp: string) => string,
): StudyCalendarDay {
  return (
    aggregateStudyCalendar(source, localDate, (candidate) => candidate === date).get(date) ??
    emptyDay(date)
  );
}

export function aggregateStudyCalendarMonth(
  source: StudyCalendarSource,
  month: string,
  localDate: (timestamp: string) => string,
): StudyCalendarMonth {
  const days = aggregateStudyCalendar(source, localDate, (date) => date.startsWith(month + '-'));
  return {
    month,
    days: [...days.values()]
      .map((day) => day.summary)
      .sort((left, right) => left.date.localeCompare(right.date)),
  };
}

function emptyDay(date: string): StudyCalendarDay {
  return {
    date,
    summary: {
      date,
      dictationCount: 0,
      reviewCount: 0,
      errorCount: 0,
      masteryCount: 0,
      plannedTaskCount: 0,
      completedTaskCount: 0,
    },
    dictations: [],
    reviews: [],
    errors: [],
    mastery: [],
    planTasks: [],
  };
}

function byRecent<T extends { occurredAt: string }>(left: T, right: T): number {
  return Date.parse(right.occurredAt) - Date.parse(left.occurredAt);
}

function aggregateStudyCalendar(
  source: StudyCalendarSource,
  localDate: (timestamp: string) => string,
  includes: (date: string) => boolean,
) {
  const days = new Map<string, StudyCalendarDay>();
  function getDay(date: string) {
    if (!includes(date)) return undefined;
    const day = days.get(date) ?? emptyDay(date);
    days.set(date, day);
    return day;
  }

  for (const record of source.dictations) {
    const day = getDay(localDate(record.occurredAt));
    if (!day) continue;
    const dictation = day.dictations.find((item) => item.sessionId === record.sessionId);
    if (!dictation) {
      day.dictations.push({ ...record, accuracy: null });
      continue;
    }
    if (Date.parse(record.occurredAt) >= Date.parse(dictation.occurredAt)) {
      dictation.occurredAt = record.occurredAt;
      dictation.activity = record.activity;
    }
    dictation.materialId ??= record.materialId;
    dictation.materialTitle ??= record.materialTitle;
    dictation.exerciseTitle ??= record.exerciseTitle;
    dictation.submittedBlankCount += record.submittedBlankCount;
    dictation.correctBlankCount += record.correctBlankCount;
    dictation.wrongBlankCount += record.wrongBlankCount;
  }
  for (const record of source.reviews) {
    const day = getDay(localDate(record.occurredAt));
    if (!day) continue;
    const review = day.reviews.find((item) => item.reviewAttemptId === record.reviewAttemptId);
    if (review) {
      review.answered ||= record.answered;
      review.rating ??= record.rating;
      if (Date.parse(record.occurredAt) > Date.parse(review.occurredAt))
        review.occurredAt = record.occurredAt;
    } else day.reviews.push({ ...record });
  }
  for (const record of source.errors) {
    getDay(localDate(record.occurredAt))?.errors.push(record);
  }
  for (const record of masteryRecords(source)) {
    getDay(localDate(record.occurredAt))?.mastery.push(record);
  }
  for (const task of source.planTasks) {
    const plannedDay = getDay(task.plannedDate);
    const completionDay = task.completedAt ? getDay(localDate(task.completedAt)) : undefined;
    if (plannedDay) {
      plannedDay.planTasks.push(task);
      plannedDay.summary.plannedTaskCount++;
    }
    if (completionDay) {
      if (completionDay !== plannedDay) completionDay.planTasks.push(task);
      completionDay.summary.completedTaskCount++;
    }
  }
  for (const day of days.values()) {
    for (const dictation of day.dictations) {
      if (dictation.submittedBlankCount > 0)
        dictation.accuracy = dictation.correctBlankCount / dictation.submittedBlankCount;
    }
    day.dictations.sort(byRecent);
    day.reviews.sort(byRecent);
    day.errors.sort(byRecent);
    day.mastery.sort(byRecent);
    day.summary.dictationCount = day.dictations.length;
    day.summary.reviewCount = day.reviews.length;
    day.summary.errorCount = day.errors.length;
    day.summary.masteryCount = day.mastery.length;
  }
  return days;
}

function masteryRecords({ masteryCandidates, earlierErrors }: StudyCalendarSource) {
  const groups = new Map<string, { firstError: number; contexts: Map<string, number> }>();
  for (const error of earlierErrors) {
    const target = normalizeLexicalKey(error.target);
    const at = Date.parse(error.occurredAt);
    const group = groups.get(target) ?? { firstError: at, contexts: new Map<string, number>() };
    group.firstError = Math.min(group.firstError, at);
    if (error.contextKey) {
      group.contexts.set(
        error.contextKey,
        Math.min(group.contexts.get(error.contextKey) ?? at, at),
      );
    }
    groups.set(target, group);
  }

  return masteryCandidates.flatMap(({ contextKey, ...record }) => {
    const group = groups.get(record.target);
    const at = Date.parse(record.occurredAt);
    if (!group || group.firstError >= at) return [];
    if (record.source === 'dictation' && contextKey && (group.contexts.get(contextKey) ?? at) < at)
      return [];
    return [record];
  });
}
