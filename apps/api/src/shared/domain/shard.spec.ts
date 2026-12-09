import { describe, expect, it } from 'vitest';

import { SHARD_COUNT, assertFeedAssignment, shardFor, shardsForInstance } from './shard.js';

const CAMPAIGN = '8a023f32-3ebd-4add-a9ee-a427ff2712e8';

describe('shardFor', () => {
  it('is stable for a campaign and inside the shard range', () => {
    const shard = shardFor(CAMPAIGN);

    expect(shard).toBe(shardFor(CAMPAIGN));
    expect(shard).toBeGreaterThanOrEqual(0);
    expect(shard).toBeLessThan(SHARD_COUNT);
  });

  it('agrees with the SQL expression the migration backfills with', () => {
    // md5('8a023f32-…') starts ca99abe; the first seven hex characters mod 16 is 14, the same
    // value `(('x' || substr(md5(...), 1, 7))::bit(28)::int % 16)` returns in Postgres.
    expect(shardFor(CAMPAIGN)).toBe(14);
  });

  it('normalises the id, so a differently-cased uuid lands in the same shard', () => {
    expect(shardFor(CAMPAIGN.toUpperCase())).toBe(shardFor(CAMPAIGN));
    expect(shardFor(` ${CAMPAIGN} `)).toBe(shardFor(CAMPAIGN));
  });

  it('spreads campaigns across every shard', () => {
    const shards = new Set(
      Array.from({ length: 400 }, (_, index) =>
        shardFor(`00000000-0000-4000-8000-${String(index).padStart(12, '0')}`),
      ),
    );

    expect(shards.size).toBe(SHARD_COUNT);
  });
});

describe('shardsForInstance', () => {
  it('gives one instance every shard', () => {
    expect(shardsForInstance(0, 1)).toEqual(
      Array.from({ length: SHARD_COUNT }, (_, shard) => shard),
    );
  });

  it('splits the shards without overlap and without a gap', () => {
    const one = shardsForInstance(0, 2);
    const two = shardsForInstance(1, 2);

    expect(one.filter((shard) => two.includes(shard))).toEqual([]);
    expect([...one, ...two].sort((left, right) => left - right)).toEqual(
      Array.from({ length: SHARD_COUNT }, (_, shard) => shard),
    );
  });

  it('handles an assignment that does not divide the shard count evenly', () => {
    const sets = Array.from({ length: 5 }, (_, instance) => shardsForInstance(instance, 5));
    const all = sets.flat().sort((left, right) => left - right);

    expect(all).toEqual(Array.from({ length: SHARD_COUNT }, (_, shard) => shard));
    expect(sets.map((set) => set.length).reduce((sum, size) => sum + size, 0)).toBe(SHARD_COUNT);
  });
});

describe('assertFeedAssignment', () => {
  it('refuses an instance outside the declared count', () => {
    expect(() => assertFeedAssignment(2, 2)).toThrow(/DELIVERY_FEED_INSTANCE must be an integer/);
    expect(() => assertFeedAssignment(-1, 2)).toThrow(/DELIVERY_FEED_INSTANCE/);
  });

  it('refuses a count of zero, a fractional count, and more instances than shards', () => {
    expect(() => assertFeedAssignment(0, 0)).toThrow(/must be a positive integer/);
    expect(() => assertFeedAssignment(0, 1.5)).toThrow(/must be a positive integer/);
    expect(() => assertFeedAssignment(0, SHARD_COUNT + 1)).toThrow(/only 16 shards/);
  });
});
