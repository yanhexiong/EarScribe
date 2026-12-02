import type { KeyboardEvent, PointerEvent, RefObject } from 'react';

export function ReviewResizeHandle({
  axis,
  label,
  value,
  minimum,
  maximum,
  minimumRemaining,
  containerRef,
  onChange,
}: {
  axis: 'column' | 'row';
  label: string;
  value: number;
  minimum: number;
  maximum: number;
  minimumRemaining: number;
  containerRef: RefObject<HTMLElement | null>;
  onChange: (value: number) => void;
}) {
  const vertical = axis === 'column';

  function maximumWithinContainer() {
    const container = containerRef.current;
    if (!container) return maximum;
    const size = vertical ? container.clientWidth : container.clientHeight;
    return Math.min(maximum, Math.max(minimum, size - minimumRemaining));
  }

  function update(event: PointerEvent<HTMLDivElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const start = Number(event.currentTarget.dataset.start ?? value);
    const origin = Number(event.currentTarget.dataset.origin ?? 0);
    const coordinate = vertical ? event.clientX : event.clientY;
    const next = Math.max(minimum, Math.min(maximumWithinContainer(), start + coordinate - origin));
    onChange(Math.round(next));
  }

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const container = containerRef.current;
    if (!container) return;
    event.preventDefault();
    const coordinate = vertical ? event.clientX : event.clientY;
    event.currentTarget.dataset.start = String(value);
    event.currentTarget.dataset.origin = String(coordinate);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function adjust(event: KeyboardEvent<HTMLDivElement>) {
    const positiveKeys = vertical ? ['ArrowRight'] : ['ArrowDown'];
    const negativeKeys = vertical ? ['ArrowLeft'] : ['ArrowUp'];
    const amount = event.shiftKey ? 64 : 16;
    if (positiveKeys.includes(event.key)) {
      event.preventDefault();
      onChange(Math.min(maximumWithinContainer(), value + amount));
    } else if (negativeKeys.includes(event.key)) {
      event.preventDefault();
      onChange(Math.max(minimum, value - amount));
    }
  }

  return (
    <div
      className={`review-resize-handle review-resize-handle--${axis}`}
      role="separator"
      aria-label={label}
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      aria-valuemin={minimum}
      aria-valuemax={maximum}
      aria-valuenow={value}
      tabIndex={0}
      onPointerDown={begin}
      onPointerMove={update}
      onPointerUp={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onKeyDown={adjust}
    />
  );
}
