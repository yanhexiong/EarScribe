import { useWindowShortcuts } from './shortcut-settings';

export function useSentenceShortcuts(enabled: boolean, select: (direction: -1 | 1) => void) {
  useWindowShortcuts(
    {
      'cloze.prev': () => select(-1),
      'cloze.next': () => select(1),
    },
    enabled,
  );
}
