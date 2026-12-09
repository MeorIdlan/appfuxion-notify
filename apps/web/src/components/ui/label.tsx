import { Label as LabelPrimitive } from 'radix-ui';
import type * as React from 'react';

import { cn } from '@/lib/utils';

function Label({ className, ...props }: React.ComponentProps<typeof LabelPrimitive.Root>) {
  return (
    <LabelPrimitive.Root
      data-slot="label"
      className={cn(
        'flex min-h-6 items-center gap-2 text-body-strong text-ink select-none',
        className,
      )}
      {...props}
    />
  );
}

export { Label };
