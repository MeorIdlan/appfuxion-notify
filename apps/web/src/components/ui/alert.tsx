import type * as React from 'react';

import { Icon, type IconName } from '@/components/Icon';
import { cn } from '@/lib/utils';

export type AlertTone = 'info' | 'success' | 'warning' | 'danger';

const TONE_CLASSES: Record<AlertTone, string> = {
  info: 'border-info bg-info-surface text-info',
  success: 'border-success bg-success-surface text-success',
  warning: 'border-warning bg-warning-surface text-warning',
  danger: 'border-danger bg-danger-surface text-danger',
};

const TONE_ICONS: Record<AlertTone, IconName> = {
  info: 'info',
  success: 'check',
  warning: 'alert',
  danger: 'alert',
};

export type AlertProps = Omit<React.ComponentProps<'div'>, 'color'> & { tone?: AlertTone };

/** The tone's own icon is the first child, so the message is never carried by colour alone. */
function Alert({ className, tone = 'info', children, ...props }: AlertProps) {
  return (
    <div
      role="alert"
      data-slot="alert"
      className={cn('flex gap-3 rounded-lg border p-4 text-body', TONE_CLASSES[tone], className)}
      {...props}
    >
      <Icon name={TONE_ICONS[tone]} className="mt-0.5" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

function AlertTitle({ className, ...props }: React.ComponentProps<'p'>) {
  return <p data-slot="alert-title" className={cn('text-body-strong', className)} {...props} />;
}

function AlertDescription({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div data-slot="alert-description" className={cn('mt-1 text-body', className)} {...props} />
  );
}

export { Alert, AlertDescription, AlertTitle };
