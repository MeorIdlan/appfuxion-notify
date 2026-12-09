import { describe, expect, it } from 'vitest';

import { FixedWindowRateLimiter } from './provider-rate-limiter.js';

describe('FixedWindowRateLimiter', () => {
  it('allows exactly the limit inside one window', () => {
    const limiter = new FixedWindowRateLimiter(2);
    const now = new Date('2026-12-09T00:00:00Z');

    expect(limiter.check(now).allowed).toBe(true);
    expect(limiter.check(now).allowed).toBe(true);

    const refused = limiter.check(now);
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBe(60);
  });

  it('resets when the window rolls over', () => {
    const limiter = new FixedWindowRateLimiter(1);
    const start = new Date('2026-12-09T00:00:00Z');

    expect(limiter.check(start).allowed).toBe(true);
    expect(limiter.check(start).allowed).toBe(false);
    expect(limiter.check(new Date(start.getTime() + 60_000)).allowed).toBe(true);
  });

  it('reports the seconds left in the window, never zero', () => {
    const limiter = new FixedWindowRateLimiter(1);
    const start = new Date('2026-12-09T00:00:00Z');

    limiter.check(start);
    const refused = limiter.check(new Date(start.getTime() + 59_500));

    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBe(1);
  });

  it('keeps one window per limiter, so a channel cannot spend another channel quota', () => {
    const email = new FixedWindowRateLimiter(1);
    const sms = new FixedWindowRateLimiter(1);
    const now = new Date('2026-12-09T00:00:00Z');

    expect(email.check(now).allowed).toBe(true);
    expect(email.check(now).allowed).toBe(false);
    expect(sms.check(now).allowed).toBe(true);
  });
});
