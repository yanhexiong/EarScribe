import type { StudyCalendarDay, StudyCalendarMonth } from '@listening/contracts';

export interface StudyCalendarApi {
  getStudyCalendarMonth(
    month: string,
    timeZone: string,
    signal?: AbortSignal,
  ): Promise<StudyCalendarMonth>;
  getStudyCalendarDay(
    date: string,
    timeZone: string,
    signal?: AbortSignal,
  ): Promise<StudyCalendarDay>;
}

export function createStudyCalendarApi(
  request: <T>(path: string, init?: RequestInit) => Promise<T>,
): StudyCalendarApi {
  return {
    getStudyCalendarMonth: (month, timeZone, signal) =>
      request('/study-calendar/month?' + new URLSearchParams({ month, timeZone }), { signal }),
    getStudyCalendarDay: (date, timeZone, signal) =>
      request('/study-calendar/day?' + new URLSearchParams({ date, timeZone }), { signal }),
  };
}
