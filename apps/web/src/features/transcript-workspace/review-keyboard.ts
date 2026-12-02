import { shortcutActions, type ShortcutOverrides } from '@listening/contracts';
import { isShortcutEditableTarget, matchShortcut } from '../../lib/shortcuts';

const transcriptActions = shortcutActions.filter((action) => action.startsWith('transcript.'));

export function matchReviewShortcut(
  event: KeyboardEvent,
  overrides: ShortcutOverrides,
  hasPickedSentences: boolean,
) {
  if (
    event.key === 'Escape' &&
    hasPickedSentences &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !isShortcutEditableTarget(event.target)
  )
    return 'clear-selection';
  return matchShortcut(event, overrides, transcriptActions);
}
