import { NOTIFICATION_STATUSES, type NotificationStatus } from '@appfuxion/shared';

import type { CampaignSnapshot } from '../domain/campaign.js';
import { estimateFinishAt, remainingDeliveries, type FinishCapacity } from './campaign-eta.js';

export interface FailureReasonCount {
  reason: string;
  count: number;
}

export interface CampaignMetrics {
  /** Delivered share of the campaign's recipients, 0–1. */
  deliveryRate: number;
  /** Successful deliveries in the last minute (FR-5's messages/minute). */
  throughputPerMinute: number;
  /** Failed jobs waiting to be re-enqueued by `retry-failures`. */
  retryQueueSize: number;
  /** Every notification status, zero-filled, so the dashboard renders a full bar. */
  statusCounts: Record<NotificationStatus, number>;
  /** The most common failure reasons, largest first. */
  errorBreakdown: FailureReasonCount[];
  /**
   * When the remaining work is expected to be done at the platform's full capacity (FR-31),
   * or null when there is nothing left to send or no capacity to send it with.
   */
  estimatedFinishAt: Date | null;
}

export interface CampaignDetails {
  campaign: CampaignSnapshot;
  metrics: CampaignMetrics;
}

/** What the store can measure; the aggregate summarises it into the API's metrics. */
export interface CampaignMeasurement {
  campaign: CampaignSnapshot;
  statusCounts: Partial<Record<NotificationStatus, number>>;
  throughputPerMinute: number;
  /** Jobs waiting on a scheduled retry: PENDING with a retry already attempted. */
  retryQueueSize: number;
  failures: FailureReasonCount[];
}

const ERROR_BREAKDOWN_LIMIT = 5;

/**
 * Turns raw counts into the metrics block (FR-9, FR-5): a rate the dashboard can draw, a
 * retry queue it can size, and an error breakdown it can label without another request.
 *
 * `capacity` is optional because the estimate is a statement about the platform, not about
 * the campaign: without a known capacity the honest value is null, never a guess.
 */
export function summariseMetrics(
  totalRecipients: number,
  measurement: Omit<CampaignMeasurement, 'campaign'>,
  capacity?: FinishCapacity,
): CampaignMetrics {
  const statusCounts = Object.fromEntries(
    NOTIFICATION_STATUSES.map((status) => [status, measurement.statusCounts[status] ?? 0]),
  ) as Record<NotificationStatus, number>;

  return {
    deliveryRate: totalRecipients === 0 ? 0 : round(statusCounts.SENT / totalRecipients),
    throughputPerMinute: measurement.throughputPerMinute,
    retryQueueSize: measurement.retryQueueSize,
    statusCounts,
    errorBreakdown: [...measurement.failures]
      .sort((left, right) => right.count - left.count)
      .slice(0, ERROR_BREAKDOWN_LIMIT),
    estimatedFinishAt:
      capacity === undefined
        ? null
        : estimateFinishAt(
            remainingDeliveries(statusCounts),
            capacity.startsAt,
            capacity.perMinute,
          ),
  };
}

function round(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}
