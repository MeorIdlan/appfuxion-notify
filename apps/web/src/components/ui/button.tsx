import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import type * as React from 'react';

import { cn } from '@/lib/utils';

/**
 * Every variant is a token pair. `primary` is the only saturated fill, so a screen has one
 * obvious action; `outline` is the default for secondary work. Height stays at the 44px
 * touch target in every size, and the focus ring comes from the global `:focus-visible` rule.
 */
const buttonVariants = cva(
  'inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-md text-body-strong whitespace-nowrap no-underline transition-colors disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        primary: 'bg-accent text-accent-ink hover:bg-accent-hover active:bg-accent-hover',
        secondary: 'bg-accent-surface text-accent hover:bg-surface-sunken active:bg-surface-sunken',
        outline:
          'border border-border-strong bg-surface-raised text-ink hover:bg-surface-sunken active:bg-surface-sunken',
        ghost: 'text-ink hover:bg-surface-sunken active:bg-surface-sunken',
        danger: 'bg-danger text-danger-ink hover:bg-danger active:bg-danger',
        link: 'min-h-0 text-accent underline underline-offset-4 hover:text-accent-hover',
      },
      size: {
        sm: 'px-3',
        md: 'px-4',
        lg: 'px-6',
        icon: 'size-11 px-0',
      },
    },
    defaultVariants: { variant: 'primary', size: 'md' },
  },
);

export type ButtonProps = React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean };

function Button({ className, variant, size, asChild = false, ...props }: ButtonProps) {
  const Comp = asChild ? Slot.Root : 'button';

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button };
