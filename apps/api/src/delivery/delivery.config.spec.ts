import { describe, expect, it } from 'vitest';

import { deliveryConfig } from './delivery.config.js';

describe('back-pressure configuration', () => {
  it('keeps the feeder between the low-water mark and the ceiling', () => {
    const config = deliveryConfig({});

    expect(config.queueLowWater).toBeGreaterThanOrEqual(0);
    expect(config.queueLowWater).toBeLessThan(config.queueHighWater);
    expect(config.queueHighWater).toBeLessThanOrEqual(config.queueMax);
  });

  it('reads the thresholds and the backlog bound from the environment', () => {
    const config = deliveryConfig({
      DELIVERY_QUEUE_MAX: '300',
      DELIVERY_QUEUE_HIGH_WATER: '250',
      DELIVERY_QUEUE_LOW_WATER: '50',
      DELIVERY_MAX_BACKLOG_MINUTES: '60',
    });

    expect(config.queueMax).toBe(300);
    expect(config.queueHighWater).toBe(250);
    expect(config.queueLowWater).toBe(50);
    expect(config.maxBacklogMinutes).toBe(60);
  });

  it('refuses a pair that would oscillate or feed a full queue', () => {
    expect(() =>
      deliveryConfig({ DELIVERY_QUEUE_HIGH_WATER: '100', DELIVERY_QUEUE_LOW_WATER: '100' }),
    ).toThrow(/DELIVERY_QUEUE_LOW_WATER/);

    expect(() =>
      deliveryConfig({ DELIVERY_QUEUE_MAX: '100', DELIVERY_QUEUE_HIGH_WATER: '200' }),
    ).toThrow(/DELIVERY_QUEUE_MAX/);
  });
});
