import { describe, expect, it } from 'vitest';

import { remainingMessages, startOfMonth } from './quota.store.js';

describe('remainingMessages', () => {
  it('uses the monthly remainder when only a limit is configured', () => {
    expect(
      remainingMessages({ monthlyMessageLimit: 100, remainingCredits: 0, usedThisMonth: 30 }),
    ).toBe(70);
  });

  it('uses the credit balance when only credits are configured', () => {
    expect(
      remainingMessages({ monthlyMessageLimit: 0, remainingCredits: 25, usedThisMonth: 0 }),
    ).toBe(25);
  });

  it('takes the tighter of the two', () => {
    expect(
      remainingMessages({ monthlyMessageLimit: 100, remainingCredits: 5, usedThisMonth: 20 }),
    ).toBe(5);
  });

  it('is unlimited when neither is configured', () => {
    expect(
      remainingMessages({ monthlyMessageLimit: 0, remainingCredits: 0, usedThisMonth: 1_000 }),
    ).toBe(Number.POSITIVE_INFINITY);
  });

  it('never goes below zero once the month is overspent', () => {
    expect(
      remainingMessages({ monthlyMessageLimit: 10, remainingCredits: 0, usedThisMonth: 14 }),
    ).toBe(0);
  });
});

describe('startOfMonth', () => {
  it('is the first instant of the UTC month', () => {
    expect(startOfMonth(new Date('2026-12-09T23:59:59.999Z'))).toEqual(
      new Date('2026-12-01T00:00:00.000Z'),
    );
  });
});
