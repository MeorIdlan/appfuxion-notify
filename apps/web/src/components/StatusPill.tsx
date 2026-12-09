import type { ReactNode } from 'react';

import { Icon, type IconName } from './Icon';

export type PillTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

const TONE_ICONS: Record<PillTone, IconName> = {
  neutral: 'activity',
  success: 'check',
  warning: 'alert',
  danger: 'alert',
  info: 'info',
};

export function StatusPill({
  tone,
  icon,
  children,
}: {
  tone: PillTone;
  icon?: IconName;
  children: ReactNode;
}) {
  return (
    <span className="pill" data-tone={tone}>
      <Icon name={icon ?? TONE_ICONS[tone]} size="sm" />
      {children}
    </span>
  );
}
