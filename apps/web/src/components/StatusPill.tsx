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

export function StatusPill({ tone, children }: { tone: PillTone; children: ReactNode }) {
  return (
    <span className="pill" data-tone={tone}>
      <Icon name={TONE_ICONS[tone]} size="sm" />
      {children}
    </span>
  );
}
