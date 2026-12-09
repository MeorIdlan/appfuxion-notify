import { Progress as ProgressPrimitive } from 'radix-ui';
import type * as React from 'react';

import { cn } from '@/lib/utils';

/**
 * `value` is always a real fraction of a known total, so the bar never claims completion
 * before the work does. An unknown total renders the caller's own indeterminate label
 * instead of a bar that guesses.
 */
function Progress({
  className,
  value,
  ...props
}: React.ComponentProps<typeof ProgressPrimitive.Root>) {
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      value={value}
      className={cn(
        'relative h-2 w-full overflow-hidden rounded-full bg-surface-sunken',
        className,
      )}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        className="progress-indicator h-full rounded-full bg-accent"
        style={{ width: `${String(value ?? 0)}%` }}
      />
    </ProgressPrimitive.Root>
  );
}

export { Progress };
