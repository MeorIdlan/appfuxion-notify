import { describe, expect, it } from 'vitest';

import { ChannelCircuitBreaker } from './circuit-breaker.js';

function build(threshold = 2, openMs = 1_000) {
  const clock = { now: 0 };
  const breaker = new ChannelCircuitBreaker(
    { failureThreshold: threshold, openMs },
    () => clock.now,
  );

  return { breaker, clock };
}

describe('ChannelCircuitBreaker', () => {
  it('allows calls until the threshold of retryable failures is reached', () => {
    const { breaker } = build();

    breaker.recordFailure('EMAIL', true);
    expect(breaker.allow('EMAIL')).toBe(true);

    breaker.recordFailure('EMAIL', true);
    expect(breaker.allow('EMAIL')).toBe(false);
    expect(breaker.isOpen('EMAIL')).toBe(true);
  });

  it('keeps one circuit per channel', () => {
    const { breaker } = build();

    breaker.recordFailure('EMAIL', true);
    breaker.recordFailure('EMAIL', true);

    expect(breaker.allow('EMAIL')).toBe(false);
    expect(breaker.allow('SMS')).toBe(true);
  });

  it('does not count a refusal the provider answered normally', () => {
    const { breaker } = build();

    for (let attempt = 0; attempt < 10; attempt += 1) {
      breaker.recordFailure('EMAIL', false);
    }

    expect(breaker.allow('EMAIL')).toBe(true);
    expect(breaker.isOpen('EMAIL')).toBe(false);
  });

  it('lets exactly one probe through once the window has passed', () => {
    const { breaker, clock } = build();

    breaker.recordFailure('EMAIL', true);
    breaker.recordFailure('EMAIL', true);
    expect(breaker.allow('EMAIL')).toBe(false);

    clock.now = 1_000;

    expect(breaker.allow('EMAIL')).toBe(true);
    expect(breaker.allow('EMAIL')).toBe(false);
  });

  it('closes on a successful probe', () => {
    const { breaker, clock } = build();

    breaker.recordFailure('EMAIL', true);
    breaker.recordFailure('EMAIL', true);
    clock.now = 1_000;

    breaker.allow('EMAIL');
    breaker.recordSuccess('EMAIL');

    expect(breaker.isOpen('EMAIL')).toBe(false);
    expect(breaker.allow('EMAIL')).toBe(true);
    expect(breaker.allow('EMAIL')).toBe(true);
  });

  it('reopens for another window when the probe fails', () => {
    const { breaker, clock } = build();

    breaker.recordFailure('EMAIL', true);
    breaker.recordFailure('EMAIL', true);
    clock.now = 1_000;

    breaker.allow('EMAIL');
    breaker.recordFailure('EMAIL', true);

    expect(breaker.allow('EMAIL')).toBe(false);
    clock.now = 1_999;
    expect(breaker.allow('EMAIL')).toBe(false);
    clock.now = 2_000;
    expect(breaker.allow('EMAIL')).toBe(true);
  });

  it('frees a probe that was granted but never used', () => {
    const { breaker, clock } = build();

    breaker.recordFailure('EMAIL', true);
    breaker.recordFailure('EMAIL', true);
    clock.now = 1_000;

    expect(breaker.allow('EMAIL')).toBe(true);
    breaker.releaseProbe('EMAIL');

    expect(breaker.allow('EMAIL')).toBe(true);
  });

  it('closes the circuit when a probe is answered with a non-retryable refusal', () => {
    const { breaker, clock } = build();

    breaker.recordFailure('EMAIL', true);
    breaker.recordFailure('EMAIL', true);
    clock.now = 1_000;

    expect(breaker.allow('EMAIL')).toBe(true); // the probe is granted

    breaker.recordFailure('EMAIL', false); // a 422: the provider answered normally

    expect(breaker.isOpen('EMAIL')).toBe(false);
    expect(breaker.allow('EMAIL')).toBe(true); // fully closed again, calls flow freely
  });

  it('reports the open window it was configured with', () => {
    const { breaker } = build(5, 45_000);

    expect(breaker.openMs).toBe(45_000);
  });
});
