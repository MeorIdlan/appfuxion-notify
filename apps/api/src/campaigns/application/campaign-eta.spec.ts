import { describe, expect, it } from 'vitest';

import {
  effectiveCapacityPerMinute,
  estimateFinishAt,
  remainingDeliveries,
} from './campaign-eta.js';

const NOW = new Date('2026-12-09T10:00:00.000Z');

describe('remainingDeliveries', () => {
  it('counts only work that can still be sent', () => {
    expect(
      remainingDeliveries({
        PENDING: 10,
        PROCESSING: 2,
        DELAYED: 3,
        SENT: 500,
        FAILED: 40,
        SKIPPED: 7,
        DISCARDED: 1,
      }),
    ).toBe(15);
  });

  it('is zero for an empty campaign', () => {
    expect(remainingDeliveries({})).toBe(0);
  });
});

describe('effectiveCapacityPerMinute', () => {
  it('multiplies the bucket rate by the accounts behind the channel', () => {
    expect(effectiveCapacityPerMinute(100, 1)).toBe(100);
    expect(effectiveCapacityPerMinute(100, 10)).toBe(1_000);
  });

  it('treats a broken account count as one account rather than none', () => {
    expect(effectiveCapacityPerMinute(100, 0)).toBe(100);
    expect(effectiveCapacityPerMinute(100, Number.NaN)).toBe(100);
  });

  it('reports no capacity when the rate itself is unusable', () => {
    expect(effectiveCapacityPerMinute(0, 4)).toBe(0);
    expect(effectiveCapacityPerMinute(Number.NaN, 4)).toBe(0);
  });
});

describe('estimateFinishAt', () => {
  it('finishes 2M on one account in about 13.9 days', () => {
    const finish = estimateFinishAt(2_000_000, NOW, 100);

    expect(finish).not.toBeNull();
    expect(finish?.getTime()).toBe(NOW.getTime() + 20_000 * 60_000);
    expect((finish!.getTime() - NOW.getTime()) / 86_400_000).toBeCloseTo(13.889, 2);
  });

  it('finishes 2M across three channels in about 4.6 days', () => {
    const finish = estimateFinishAt(2_000_000, NOW, effectiveCapacityPerMinute(100, 3));

    expect((finish!.getTime() - NOW.getTime()) / 86_400_000).toBeCloseTo(4.63, 2);
  });

  it('rounds up to the minute so the estimate is never early', () => {
    const finish = estimateFinishAt(101, NOW, 100);

    expect(finish?.getTime()).toBe(NOW.getTime() + 2 * 60_000);
  });

  it('has nothing to say when no work is left', () => {
    expect(estimateFinishAt(0, NOW, 100)).toBeNull();
  });

  it('has nothing to say when there is no capacity to spend', () => {
    expect(estimateFinishAt(2_000_000, NOW, 0)).toBeNull();
  });

  it('starts from the campaign schedule when it is still ahead', () => {
    const scheduled = new Date('2026-12-10T09:00:00.000Z');
    const finish = estimateFinishAt(1_000, scheduled, 100);

    expect(finish?.getTime()).toBe(scheduled.getTime() + 10 * 60_000);
  });
});
