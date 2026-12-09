import type { CampaignStatus } from '@appfuxion/shared';

import { type IconName } from '@/components/Icon';
import { StatusPill, type PillTone } from '@/components/StatusPill';

const STATUS: Record<CampaignStatus, { tone: PillTone; label: string; icon: IconName }> = {
  SCHEDULED: { tone: 'neutral', label: 'Scheduled', icon: 'clock' },
  RUNNING: { tone: 'info', label: 'Running', icon: 'activity' },
  COMPLETED: { tone: 'success', label: 'Completed', icon: 'check' },
  FAILED: { tone: 'danger', label: 'Failed', icon: 'alert' },
};

/** Status is a glyph and a word as well as a tint, in the table and the detail header alike. */
export function CampaignStatusPill({ status }: { status: CampaignStatus }) {
  const { tone, label, icon } = STATUS[status];

  return (
    <StatusPill tone={tone} icon={icon}>
      {label}
    </StatusPill>
  );
}
