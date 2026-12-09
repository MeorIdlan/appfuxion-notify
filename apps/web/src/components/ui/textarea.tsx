import type * as React from 'react';

import { cn } from '@/lib/utils';

function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'min-h-28 w-full rounded-md border border-border-strong bg-surface-raised px-3 py-2 text-body text-ink transition-colors',
        'placeholder:text-ink-subtle hover:border-ink-muted',
        'disabled:cursor-not-allowed disabled:bg-surface-sunken disabled:text-ink-muted',
        'aria-invalid:border-danger aria-invalid:text-danger',
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
