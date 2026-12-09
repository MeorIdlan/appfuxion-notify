import type { CampaignStatus, Channel, NotificationStatus } from '@appfuxion/shared';
/** The API's own snapshot, as it arrives over JSON: dates are ISO strings. */
export interface Campaign {
  id: string;
  tenantId: string;
  name: string;
  channel: Channel;
  template: string;
  scheduleTime: string | null;
  transactional: boolean;
  status: CampaignStatus;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  createdAt: string;
}

export interface CampaignPage {
  data: Campaign[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface FailureReasonCount {
  reason: string;
  count: number;
}

export interface CampaignMetrics {
  /** Delivered share of the recipients, 0–1. */
  deliveryRate: number;
  throughputPerMinute: number;
  retryQueueSize: number;
  /** Every notification status, zero-filled. */
  statusCounts: Record<NotificationStatus, number>;
  /** The most common failure reasons, largest first. */
  errorBreakdown: FailureReasonCount[];
  /**
   * When the remaining work is expected to finish at the platform's full capacity, or null
   * when nothing is left or there is no capacity to spend (FR-31).
   */
  estimatedFinishAt: string | null;
}

export interface CampaignDetails {
  campaign: Campaign;
  metrics: CampaignMetrics;
}

export interface RetryFailuresResult {
  campaignId: string;
  requeued: number;
  status: CampaignStatus;
}
