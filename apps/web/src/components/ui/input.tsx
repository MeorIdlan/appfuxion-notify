import type * as React from 'react';

import { cn } from '@/lib/utils';

/**
 * A control boundary is `border-strong` (3:1 on every surface), never the decorative
 * hairline: an input must be findable without hovering it. Invalid state is a red border and
 * red text, and the field's own error message carries the words.
 */
function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'h-11 w-full min-w-0 rounded-md border border-border-strong bg-surface-raised px-3 text-body text-ink transition-colors',
        'placeholder:text-ink-subtle hover:border-ink-muted',
        'disabled:cursor-not-allowed disabled:bg-surface-sunken disabled:text-ink-muted',
        'aria-invalid:border-danger aria-invalid:text-danger',
        className,
      )}
      {...props}
    />
  );
}

export { Input };
