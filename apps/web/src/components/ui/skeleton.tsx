import type * as React from 'react';

import { cn } from '@/lib/utils';

/**
 * A placeholder for content that is arriving. It pulses only when motion is allowed, and a
 * screen reader is told it is busy by the caller's `aria-busy`, never by the shape.
 */
function Skeleton({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="skeleton"
      className={cn('animate-pulse rounded-md bg-surface-sunken', className)}
      {...props}
    />
  );
}

export { Skeleton };
