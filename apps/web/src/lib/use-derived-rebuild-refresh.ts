import { useEffect } from 'react';

/** Retry a read only while its derived projection is rebuilding. */
export function useDerivedRebuildRefresh(
  load: () => void,
  rebuilding: boolean,
  loading: boolean,
): void {
  useEffect(() => {
    if (!rebuilding || loading) return;
    const timer = window.setTimeout(load, 2000);
    return () => window.clearTimeout(timer);
  }, [load, rebuilding, loading]);
}
