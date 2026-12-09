import type { Channel } from '@appfuxion/shared';

/**
 * One message as the notification rules see it. Built at ingest (no job id yet) and in the
 * worker (after the claim), so one rule implementation serves both seams.
 */
export interface NotificationRuleContext {
  tenantId: string;
  campaignId: string;
  /** Null during ingest: the job row does not exist until the batch is written. */
  jobId: string | null;
  /** 1 for the first attempt; a retry of the same job is still the same message. */
  attempt: number;
  channel: Channel;
  recipient: {
    recipientId: string;
    email: string | null;
    phone: string | null;
    /** IANA zone the quiet-hours rule measures the local clock in (FR-26). */
    timezone: string;
  };
  template: string;
  /** The rendered message: dedup fingerprints exactly what would be sent. */
  body: string;
  /** A transactional campaign ignores quiet hours (FR-26). */
  transactional: boolean;
  now: Date;
}

/** A whole upload, for rules whose level is the tenant (FR-28). */
export interface CampaignRuleContext {
  tenantId: string;
  campaignId: string | null;
  /** Recipients this upload has accepted so far, including the batch being checked. */
  requestedMessages: number;
  /** What the tenant may still create this period; infinite when no package is set. */
  remainingMessages: number;
  now: Date;
}
