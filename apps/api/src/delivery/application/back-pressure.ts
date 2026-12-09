import type { DeliveryConfig } from '../delivery.config.js';

/**
 * The high-water mark for a channel (FR-33), derived from how fast the feeder is actually publishing.
 *
 * A fixed mark assumes a rate. 5,000 messages is 45 seconds of work at 110/s and 87 seconds at 57/s;
 * a backlog that is longer than the lease is work the feeder hands out a second time while the first
 * copy is still queued. Deriving the mark from the measured rate keeps the backlog at the same
 * number of *seconds* of work whatever the rate turns out to be.
 *
 * `queueBacklogSafety` keeps it under the lease on purpose: the queue should never hold more than a
 * fraction of a lease, so a message's lease cannot expire before it is consumed.
 *
 * No rate yet (a cold start, or an idle feeder) keeps the configured mark: a derived value from one
 * sample would be noise, and the configured value is a safe default.
 */
export function effectiveHighWater(
  ratePerSecond: number,
  config: Pick<
    DeliveryConfig,
    | 'queueHighWater'
    | 'queueLowWater'
    | 'queueMax'
    | 'feedBatchSize'
    | 'leaseMs'
    | 'queueBacklogSafety'
  >,
): number {
  if (!Number.isFinite(ratePerSecond) || ratePerSecond <= 0) {
    return config.queueHighWater;
  }

  const floor = config.queueLowWater + config.feedBatchSize;
  const target = Math.floor(ratePerSecond * (config.leaseMs / 1_000) * config.queueBacklogSafety);

  return Math.min(config.queueMax, Math.max(floor, target));
}
