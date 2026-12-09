import type { ReactNode } from 'react';

import { Icon, type IconName } from '@/components/Icon';
import { cn } from '@/lib/utils';

export type StateTone = 'neutral' | 'danger';

const TONE_CLASSES: Record<StateTone, { circle: string; icon: string }> = {
  neutral: { circle: 'bg-surface-sunken', icon: 'text-ink-muted' },
  danger: { circle: 'bg-danger-surface', icon: 'text-danger' },
};

/**
 * One shape for the states a data view can be in when it has nothing to show: no rows, no
 * match, no tenant, a failed request. The screen supplies the words and the action; the
 * layout, the icon treatment and the typography stay the same everywhere, so an operator
 * learns the pattern once.
 */
export function StateMessage({
  tone = 'neutral',
  icon,
  title,
  description,
  action,
  compact = false,
}: {
  tone?: StateTone;
  icon: IconName;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
}) {
  const classes = TONE_CLASSES[tone];

  return (
    <div className={cn('flex flex-col items-center gap-2 text-center', compact ? 'py-8' : 'py-12')}>
      <span
        aria-hidden="true"
        className={cn(
          'flex size-11 items-center justify-center rounded-full',
          classes.circle,
          classes.icon,
        )}
      >
        <Icon name={icon} />
      </span>
      <p className="text-body-strong text-ink">{title}</p>
      {description !== undefined && (
        <div className="max-w-prose text-body text-ink-muted">{description}</div>
      )}
      {action !== undefined && (
        <div className="mt-2 flex flex-wrap justify-center gap-2">{action}</div>
      )}
    </div>
  );
}
