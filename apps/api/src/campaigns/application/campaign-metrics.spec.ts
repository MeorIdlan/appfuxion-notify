import { describe, expect, it } from 'vitest';

import { summariseMetrics } from './campaign-metrics.js';

describe('summariseMetrics', () => {
  it('zero-fills every notification status so the dashboard can draw a full bar', () => {
    const metrics = summariseMetrics(10, {
      statusCounts: { SENT: 4 },
      throughputPerMinute: 3,
      retryQueueSize: 0,
      failures: [],
    });

    expect(metrics.statusCounts).toEqual({
      PENDING: 0,
      PROCESSING: 0,
      SENT: 4,
      FAILED: 0,
      SKIPPED: 0,
      DELAYED: 0,
      DISCARDED: 0,
    });
  });

  it('reports the delivery rate against the campaign total, rounded', () => {
    const metrics = summariseMetrics(3, {
      statusCounts: { SENT: 2, FAILED: 1 },
      throughputPerMinute: 0,
      retryQueueSize: 0,
      failures: [],
    });

    expect(metrics.deliveryRate).toBe(0.6667);
  });

  it('reports zero rather than dividing by an empty campaign', () => {
    const metrics = summariseMetrics(0, {
      statusCounts: {},
      throughputPerMinute: 0,
      retryQueueSize: 0,
      failures: [],
    });

    expect(metrics.deliveryRate).toBe(0);
    expect(metrics.retryQueueSize).toBe(0);
  });

  it('reports the retry queue the store measured, not the failed count', () => {
    const metrics = summariseMetrics(10, {
      statusCounts: { SENT: 5, FAILED: 3, SKIPPED: 2 },
      throughputPerMinute: 30,
      retryQueueSize: 4,
      failures: [],
    });

    expect(metrics.retryQueueSize).toBe(4);
    expect(metrics.throughputPerMinute).toBe(30);
  });

  it('orders the error breakdown by count and keeps the top five', () => {
    const metrics = summariseMetrics(20, {
      statusCounts: { FAILED: 20 },
      throughputPerMinute: 0,
      retryQueueSize: 0,
      failures: [
        { reason: 'rate_limited', count: 2 },
        { reason: 'provider_timeout', count: 9 },
        { reason: 'invalid_number', count: 4 },
        { reason: 'unknown', count: 1 },
        { reason: 'bounce', count: 3 },
        { reason: 'rejected', count: 1 },
      ],
    });

    expect(metrics.errorBreakdown).toEqual([
      { reason: 'provider_timeout', count: 9 },
      { reason: 'invalid_number', count: 4 },
      { reason: 'bounce', count: 3 },
      { reason: 'rate_limited', count: 2 },
      { reason: 'unknown', count: 1 },
    ]);
  });
});
