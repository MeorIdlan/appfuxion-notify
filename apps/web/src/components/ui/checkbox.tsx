import { Checkbox as CheckboxPrimitive } from 'radix-ui';
import type * as React from 'react';

import { Icon } from '@/components/Icon';
import { cn } from '@/lib/utils';

/**
 * The box is 20px so a dense form stays dense; the 44px target is the labelled row that
 * wraps it (`<label class="flex min-h-11 items-center gap-3">`).
 */
function Checkbox({ className, ...props }: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        'peer size-5 shrink-0 rounded-sm border border-border-strong bg-surface-raised text-accent-ink transition-colors',
        'disabled:cursor-not-allowed disabled:opacity-50',
        'aria-checked:border-accent aria-checked:bg-accent',
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator className="flex items-center justify-center">
        <Icon name="check" size="sm" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
