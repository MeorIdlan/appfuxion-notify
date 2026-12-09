import { createHash } from 'node:crypto';

/**
 * How many shards the delivery feed is partitioned into (FR-32). A constant, not a setting: the
 * value is baked into every stored row and into the index, so changing it is a migration and a
 * backfill. How many *processes* serve those shards is deployment configuration (see
 * `shardsForInstance`), which is the part that has to change often.
 */
export const SHARD_COUNT = 16;

/**
 * The shard a campaign's jobs live in.
 *
 * It hashes the **campaign**, not the job: a two-million-recipient campaign has to occupy one
 * shard, or it would occupy all of them and starve every other tenant - which is the fairness
 * problem this partition exists to solve.
 *
 * The digest is md5 because the same expression runs in SQL when a migration backfills rows that
 * predate the column (`docs/scaling.md` §8). Two implementations of one hash is a bug waiting to
 * happen, so the SQL takes the first seven hex characters and the modulo of that - well inside a
 * signed 32-bit integer, so neither side has to reason about sign.
 */
export function shardFor(campaignId: string): number {
  const digest = createHash('md5').update(campaignId.trim().toLowerCase()).digest('hex');

  return parseInt(digest.slice(0, 7), 16) % SHARD_COUNT;
}

/**
 * The shards one feeder process takes when the feed is split across `instances` processes: the
 * shards whose remainder is this instance's index, so the sets are disjoint and their union is
 * every shard.
 */
export function shardsForInstance(instance: number, instances: number): number[] {
  assertFeedAssignment(instance, instances);

  return Array.from({ length: SHARD_COUNT }, (_, shard) => shard).filter(
    (shard) => shard % instances === instance,
  );
}

/**
 * A deployment that overlaps (two feeders on the same shard) or leaves a shard unserved (work
 * nobody leases) is a configuration error, not a degraded mode: refuse it at boot with the numbers
 * that are wrong rather than letting it look like a slow campaign.
 */
export function assertFeedAssignment(instance: number, instances: number): void {
  if (!Number.isInteger(instances) || instances < 1) {
    throw new Error(`DELIVERY_FEED_INSTANCES must be a positive integer, got ${String(instances)}`);
  }

  if (instances > SHARD_COUNT) {
    throw new Error(
      `DELIVERY_FEED_INSTANCES is ${String(instances)} but there are only ${SHARD_COUNT} shards; ` +
        'extra instances would have no work and every shard would already be served',
    );
  }

  if (!Number.isInteger(instance) || instance < 0 || instance >= instances) {
    throw new Error(
      `DELIVERY_FEED_INSTANCE must be an integer in 0..${String(instances - 1)}, got ${String(instance)}`,
    );
  }
}
