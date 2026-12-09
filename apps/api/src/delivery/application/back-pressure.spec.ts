import { describe, expect, it } from 'vitest';

import type { DeliveryConfig } from '../delivery.config.js';
import { effectiveHighWater } from './back-pressure.js';

const config: Pick<
  DeliveryConfig,
  | 'queueHighWater'
  | 'queueLowWater'
  | 'queueMax'
  | 'feedBatchSize'
  | 'leaseMs'
  | 'queueBacklogSafety'
> = {
  queueHighWater: 5_000,
  queueLowWater: 1_000,
  queueMax: 20_000,
  feedBatchSize: 200,
  leaseMs: 60_000,
  queueBacklogSafety: 0.8,
};

describe('effectiveHighWater', () => {
  it('keeps the configured mark until a rate is known', () => {
    expect(effectiveHighWater(0, config)).toBe(5_000);
    expect(effectiveHighWater(Number.NaN, config)).toBe(5_000);
  });

  it('derives the mark from the rate and the lease', () => {
    // 57/s is the measured delivery rate at the default prefetch: 57 x 60 s x 0.8 = 2,736.
    expect(effectiveHighWater(57, config)).toBe(2_736);
    expect(effectiveHighWater(100, config)).toBe(4_800);
  });

  it('never lets a paused queue fall below the low-water mark plus a batch', () => {
    // 1/s x 60 s x 0.8 = 48, which is below where the feeder resumes: the floor wins.
    expect(effectiveHighWater(1, config)).toBe(1_200);
  });

  it('never asks for more than the queue can hold', () => {
    expect(effectiveHighWater(1_000, config)).toBe(20_000);
  });

  it('honours the safety factor', () => {
    expect(effectiveHighWater(100, { ...config, queueBacklogSafety: 0.5 })).toBe(3_000);
    expect(effectiveHighWater(100, { ...config, queueBacklogSafety: 1 })).toBe(6_000);
  });
});
