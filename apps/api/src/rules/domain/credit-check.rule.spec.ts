import { describe, expect, it } from 'vitest';

import type { CampaignRuleContext } from './contexts.js';
import { CreditCheckRule } from './credit-check.rule.js';

const rule = new CreditCheckRule();

function context(requestedMessages: number, remainingMessages: number): CampaignRuleContext {
  return {
    tenantId: 'tenant-1',
    campaignId: null,
    requestedMessages,
    remainingMessages,
    now: new Date('2026-12-09T12:00:00Z'),
  };
}

describe('CreditCheckRule', () => {
  it('allows a campaign that fits the remaining quota', () => {
    expect(rule.evaluate(context(10, 10))).toBeNull();
    expect(rule.evaluate(context(0, 1))).toBeNull();
  });

  it('rejects a campaign one message over the quota', () => {
    expect(rule.evaluate(context(11, 10))).toMatchObject({
      action: 'REJECT',
      reason: 'the campaign needs 11 messages but only 10 remain',
    });
  });

  it('rejects an upload when nothing remains, even before counting rows', () => {
    expect(rule.evaluate(context(0, 0))).toMatchObject({ action: 'REJECT' });
  });

  it('allows an unlimited tenant', () => {
    expect(rule.evaluate(context(2_000_000, Number.POSITIVE_INFINITY))).toBeNull();
  });
});
