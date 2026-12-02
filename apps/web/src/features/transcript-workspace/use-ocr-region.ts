import {
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent,
  type PointerEvent,
  type SetStateAction,
} from 'react';
import type { SubtitleRegion } from '../../api/proposed';
import {
  subtitleRegionHandles,
  transformSubtitleRegion,
  type SubtitleRegionAction,
} from '../../lib/subtitle-region';

type DragState = {
  pointerId: number;
  start: { x: number; y: number };
  region: SubtitleRegion;
  action: SubtitleRegionAction | 'draw';
};

const regionActions = new Set<string>(subtitleRegionHandles.map(([direction]) => direction));

export function useOcrRegion(
  region: SubtitleRegion,
  setRegion: Dispatch<SetStateAction<SubtitleRegion>>,
  onManualChange: () => void,
) {
  const stageRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const [dragAction, setDragAction] = useState<string | null>(null);

  function pointAt(event: PointerEvent<HTMLDivElement>) {
    const stage = stageRef.current;
    if (!stage) return null;
    const box = stage.getBoundingClientRect();
    if (!box.width || !box.height) return null;
    return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height };
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || dragRef.current) return;
    const point = pointAt(event);
    if (!point) return;
    const actionName = (event.target as HTMLElement).closest<HTMLElement>('[data-region-action]')
      ?.dataset.regionAction;
    const action = actionName === 'move' || isRegionAction(actionName) ? actionName : 'draw';
    dragRef.current = { pointerId: event.pointerId, start: point, region, action };
    setDragAction(action);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    const point = pointAt(event);
    if (!drag || drag.pointerId !== event.pointerId || !point) return;
    if (drag.action === 'draw') {
      setRegion({
        left: clamp(Math.min(drag.start.x, point.x)),
        right: clamp(Math.max(drag.start.x, point.x)),
        top: clamp(Math.min(drag.start.y, point.y)),
        bottom: clamp(Math.max(drag.start.y, point.y)),
      });
    } else setRegion(transformSubtitleRegion(drag.region, drag.action, drag.start, point));
    onManualChange();
  }

  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerId !== dragRef.current?.pointerId) return;
    onPointerMove(event);
    dragRef.current = null;
    setDragAction(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  }

  function onPointerCancel() {
    dragRef.current = null;
    setDragAction(null);
  }

  function onNudgeRegion(event: KeyboardEvent<HTMLButtonElement>) {
    const key = event.key;
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(key)) return;
    const action = event.currentTarget.dataset.regionAction;
    const knownAction = action === 'move' || isRegionAction(action) ? action : null;
    if (!knownAction) return;
    const dx = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
    const dy = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0;
    if (
      knownAction !== 'move' &&
      ((dx !== 0 && !knownAction.includes(dx < 0 ? 'w' : 'e')) ||
        (dy !== 0 && !knownAction.includes(dy < 0 ? 'n' : 's')))
    )
      return;
    event.preventDefault();
    const step = event.shiftKey ? 0.02 : 0.005;
    setRegion(
      transformSubtitleRegion(region, knownAction, { x: 0, y: 0 }, { x: dx * step, y: dy * step }),
    );
    onManualChange();
  }

  return {
    stageRef,
    dragAction,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onNudgeRegion,
  };
}

function clamp(value: number): number {
  return Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000;
}

function isRegionAction(
  value: string | undefined,
): value is (typeof subtitleRegionHandles)[number][0] {
  return value !== undefined && regionActions.has(value);
}
