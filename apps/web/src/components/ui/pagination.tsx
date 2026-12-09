import type * as React from 'react';

import { Icon } from '@/components/Icon';
import { cn } from '@/lib/utils';

/**
 * A page control, not a link list: the dashboard changes its query state, so every control
 * is a button with an accessible name. The current page carries `aria-current`, which is
 * both the visual fill and the announcement.
 */
function Pagination({ className, ...props }: React.ComponentProps<'nav'>) {
  return (
    <nav
      role="navigation"
      aria-label="Pagination"
      data-slot="pagination"
      className={cn('flex w-full items-center justify-between gap-2', className)}
      {...props}
    />
  );
}

function PaginationContent({ className, ...props }: React.ComponentProps<'ul'>) {
  return (
    <ul
      data-slot="pagination-content"
      className={cn('flex flex-wrap items-center gap-1', className)}
      {...props}
    />
  );
}

function PaginationItem({ ...props }: React.ComponentProps<'li'>) {
  return <li data-slot="pagination-item" {...props} />;
}

type PaginationControlProps = React.ComponentProps<'button'> & { isActive?: boolean };

function PaginationLink({ className, isActive = false, ...props }: PaginationControlProps) {
  return (
    <button
      type="button"
      data-slot="pagination-link"
      aria-current={isActive ? 'page' : undefined}
      className={cn(
        'inline-flex size-11 items-center justify-center rounded-md text-body-strong tabular-nums transition-colors',
        isActive ? 'bg-accent text-accent-ink' : 'text-ink hover:bg-surface-sunken',
        className,
      )}
      {...props}
    />
  );
}

function PaginationPrevious({ className, ...props }: React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      data-slot="pagination-previous"
      className={cn(
        'inline-flex min-h-11 items-center gap-2 rounded-md px-3 text-body-strong text-ink transition-colors hover:bg-surface-sunken disabled:pointer-events-none disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <Icon name="chevron-left" size="sm" />
      Previous
    </button>
  );
}

function PaginationNext({ className, ...props }: React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      data-slot="pagination-next"
      className={cn(
        'inline-flex min-h-11 items-center gap-2 rounded-md px-3 text-body-strong text-ink transition-colors hover:bg-surface-sunken disabled:pointer-events-none disabled:opacity-50',
        className,
      )}
      {...props}
    >
      Next
      <Icon name="chevron-right" size="sm" />
    </button>
  );
}

function PaginationEllipsis({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="pagination-ellipsis"
      aria-hidden="true"
      className={cn('inline-flex size-11 items-center justify-center text-ink-subtle', className)}
      {...props}
    >
      <Icon name="more" />
    </span>
  );
}

export {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
};
