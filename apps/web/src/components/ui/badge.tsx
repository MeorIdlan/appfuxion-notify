import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';

import { cn } from '@/lib/utils';

/**
 * A badge is a state, so it is never colour alone: `tint` pairs the tone's readable text
 * with its own surface, `solid` pairs the tone's `-ink` label with a solid fill, and the
 * caller always supplies an icon and a word next to it.
 */
const badgeVariants = cva(
  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-caption font-medium whitespace-nowrap',
  {
    variants: {
      tone: {
        neutral: '',
        accent: '',
        success: '',
        warning: '',
        danger: '',
        info: '',
      },
      variant: {
        tint: '',
        solid: 'border-transparent',
      },
    },
    compoundVariants: [
      {
        tone: 'neutral',
        variant: 'tint',
        className: 'border-border bg-surface-sunken text-ink-muted',
      },
      { tone: 'accent', variant: 'tint', className: 'border-accent bg-accent-surface text-accent' },
      {
        tone: 'success',
        variant: 'tint',
        className: 'border-success bg-success-surface text-success',
      },
      {
        tone: 'warning',
        variant: 'tint',
        className: 'border-warning bg-warning-surface text-warning',
      },
      { tone: 'danger', variant: 'tint', className: 'border-danger bg-danger-surface text-danger' },
      { tone: 'info', variant: 'tint', className: 'border-info bg-info-surface text-info' },
      { tone: 'neutral', variant: 'solid', className: 'bg-ink text-surface' },
      { tone: 'accent', variant: 'solid', className: 'bg-accent text-accent-ink' },
      { tone: 'success', variant: 'solid', className: 'bg-success text-success-ink' },
      { tone: 'warning', variant: 'solid', className: 'bg-warning text-warning-ink' },
      { tone: 'danger', variant: 'solid', className: 'bg-danger text-danger-ink' },
      { tone: 'info', variant: 'solid', className: 'bg-info text-info-ink' },
    ],
    defaultVariants: { tone: 'neutral', variant: 'tint' },
  },
);

export type BadgeProps = React.ComponentProps<'span'> & VariantProps<typeof badgeVariants>;

function Badge({ className, tone, variant, ...props }: BadgeProps) {
  return (
    <span
      data-slot="badge"
      className={cn(badgeVariants({ tone, variant }), className)}
      {...props}
    />
  );
}

export { Badge };
