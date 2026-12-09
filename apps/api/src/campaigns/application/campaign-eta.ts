import { NOTIFICATION_STATUSES, type NotificationStatus } from '@appfuxion/shared';

/**
 * The campaign's finish estimate (FR-31). A two-million-recipient campaign is provider-bound,
 * so the honest answer to "when will this finish?" is not a measured rate but the capacity the
 * platform is allowed to use: the shared token bucket's rate times the number of provider
 * accounts behind this channel.
 *
 * Both inputs are configuration, not guesses. Change the account count and the answer moves,
 * which is the whole point of having the estimate at all.
 */
export interface FinishCapacity {
  /** Messages the platform may send per minute on this campaign's channel. */
  perMinute: number;
  /** When the work can start: now, or the campaign's schedule if that is still ahead. */
  startsAt: Date;
}

/**
 * How many messages the platform may send per minute on one channel. A missing or nonsensical
 * account count is one account, not zero: a configuration mistake must not silently read as
 * "this will never finish".
 */
export function effectiveCapacityPerMinute(
  ratePerMinute: number,
  accountsPerChannel: number,
): number {
  if (!Number.isFinite(ratePerMinute) || ratePerMinute <= 0) {
    return 0;
  }

  const accounts =
    Number.isFinite(accountsPerChannel) && accountsPerChannel >= 1
      ? Math.floor(accountsPerChannel)
      : 1;

  return ratePerMinute * accounts;
}

/**
 * Jobs that still have to be delivered. SENT, FAILED, SKIPPED and DISCARDED are terminal: a
 * campaign with 90% failed deliveries has less work left, not more.
 */
export function remainingDeliveries(
  statusCounts: Partial<Record<NotificationStatus, number>>,
): number {
  return NOTIFICATION_STATUSES.filter((status) =>
    ['PENDING', 'PROCESSING', 'DELAYED'].includes(status),
  ).reduce((total, status) => total + (statusCounts[status] ?? 0), 0);
}

/**
 * The moment the remaining work is expected to be done, or null when there is nothing left or
 * no capacity to do it with. Rounded up to the minute: an estimate that claims "12:00:37" is a
 * measurement, and this is not one.
 */
export function estimateFinishAt(
  remaining: number,
  startsAt: Date,
  capacityPerMinute: number,
): Date | null {
  if (!Number.isFinite(remaining) || remaining <= 0) {
    return null;
  }

  if (!Number.isFinite(capacityPerMinute) || capacityPerMinute <= 0) {
    return null;
  }

  const minutes = Math.ceil(remaining / capacityPerMinute);

  return new Date(startsAt.getTime() + minutes * 60_000);
}
