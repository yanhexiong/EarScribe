import { useCopy } from '../i18n/context';
import type { CSSProperties, ReactNode } from 'react';
import './blank-word-slots.css';

export function BlankWordSlots({
  wordCount,
  children,
  className = '',
  descriptionId,
  accessibleLabel,
}: {
  wordCount: number;
  children?: ReactNode;
  className?: string;
  descriptionId?: string;
  accessibleLabel?: string;
}) {
  const t = useCopy();
  const count = Math.max(1, Math.floor(wordCount));
  const totalWidthEm = count * 3.85 + (count - 1) * 0.35;
  return (
    <span
      className={'blank-word-slots ' + className}
      style={
        {
          '--blank-word-count': count,
          '--blank-word-width': `${totalWidthEm}em`,
        } as CSSProperties
      }
      role={accessibleLabel ? 'img' : undefined}
      aria-label={accessibleLabel ? t(accessibleLabel) : undefined}
    >
      {children ? <span className="blank-word-slots__content">{children}</span> : null}
      {Array.from({ length: count }, (_, index) => (
        <span className="blank-word-slots__line" key={index} aria-hidden="true" />
      ))}
      {descriptionId ? (
        <span className="blank-word-slots__description" id={descriptionId}>
          {t('此空包含 {0} 个词', undefined, [count])}
        </span>
      ) : null}
    </span>
  );
}
