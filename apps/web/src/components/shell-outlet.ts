import type { TaskSummary } from '@listening/contracts';
import { useEffect } from 'react';
import { useLocation, useOutletContext } from 'react-router-dom';

export interface ShellOutlet {
  setCrumb(crumb: { pathname: string; title: string }): void;
  viewJobs(tasks: TaskSummary[]): void;
}

export function usePageCrumb(title?: string) {
  const { pathname } = useLocation();
  const setCrumb = useOutletContext<ShellOutlet | null>()?.setCrumb;
  useEffect(() => {
    if (title) setCrumb?.({ pathname, title });
  }, [pathname, setCrumb, title]);
}
