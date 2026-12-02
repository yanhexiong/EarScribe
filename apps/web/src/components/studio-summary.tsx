import { ChevronRight } from 'lucide-react';
import type { ComponentPropsWithRef } from 'react';

export function StudioSummary({ className, children, ...props }: ComponentPropsWithRef<'summary'>) {
  return (
    <summary {...props} className={className ? `studio-summary ${className}` : 'studio-summary'}>
      <ChevronRight className="studio-summary__chevron" size={15} aria-hidden="true" />
      {children}
    </summary>
  );
}
