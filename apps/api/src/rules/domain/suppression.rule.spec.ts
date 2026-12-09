import { describe, expect, it } from 'vitest';
import type { Channel } from '@appfuxion/shared';

import { SuppressionStore } from '../application/suppression.store.js';
import type { NotificationRuleContext } from './contexts.js';
import { SuppressionRule } from './suppression.rule.js';

class FakeStore extends SuppressionStore {
  readonly queries: { tenantId: string; channel: Channel; addresses: readonly string[] }[] = [];
  suppressed = new Set<string>();

  suppressedAddresses(
    tenantId: string,
    channel: Channel,
    addresses: readonly string[],
  ): Promise<Set<string>> {
    this.queries.push({ tenantId, channel, addresses });
    return Promise.resolve(new Set(addresses.filter((address) => this.suppressed.has(address))));
  }

  list(): Promise<never[]> {
    return Promise.resolve([]);
  }

  add(): Promise<never> {
    throw new Error('not used');
  }

  remove(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

function context(
  recipientId: string,
  channel: Channel,
  contact: { email?: string | null; phone?: string | null } = {},
): NotificationRuleContext {
  return {
    tenantId: 'tenant-1',
    campaignId: 'campaign-1',
    jobId: null,
    attempt: 1,
    channel,
    recipient: {
      recipientId,
      email: contact.email ?? null,
      phone: contact.phone ?? null,
      timezone: 'Asia/Kuala_Lumpur',
    },
    template: 'Hello {{recipientId}}',
    body: `Hello ${recipientId}`,
    transactional: false,
    now: new Date('2026-12-09T12:00:00Z'),
  };
}

describe('SuppressionRule', () => {
  it('skips only the addresses on the list', async () => {
    const store = new FakeStore();
    const rule = new SuppressionRule(store);
    store.suppressed.add('opted-out@example.com');

    const outcomes = await rule.evaluateMany([
      context('r1', 'EMAIL', { email: 'opted-out@example.com' }),
      context('r2', 'EMAIL', { email: 'stays@example.com' }),
    ]);

    expect(outcomes[0]).toMatchObject({ action: 'SKIP' });
    expect(outcomes[1]).toBeNull();
  });

  it('answers a whole batch with one query per tenant and channel', async () => {
    const store = new FakeStore();
    const rule = new SuppressionRule(store);

    await rule.evaluateMany([
      context('r1', 'EMAIL', { email: 'a@example.com' }),
      context('r2', 'EMAIL', { email: 'b@example.com' }),
      context('r3', 'SMS', { phone: '+60123456789' }),
    ]);

    expect(store.queries).toHaveLength(2);
    expect(store.queries[0]).toMatchObject({
      channel: 'EMAIL',
      addresses: ['a@example.com', 'b@example.com'],
    });
    expect(store.queries[1]).toMatchObject({ channel: 'SMS', addresses: ['+60123456789'] });
  });

  it('uses the channel address: phone for SMS, recipient id for push', async () => {
    const store = new FakeStore();
    const rule = new SuppressionRule(store);
    store.suppressed.add('+60123456789');
    store.suppressed.add('device-key');

    const outcomes = await rule.evaluateMany([
      context('r1', 'SMS', { phone: '+60123456789' }),
      context('device-key', 'PUSH'),
      context('r2', 'PUSH'),
    ]);

    expect(outcomes[0]).toMatchObject({ action: 'SKIP' });
    expect(outcomes[1]).toMatchObject({ action: 'SKIP' });
    expect(outcomes[2]).toBeNull();
  });

  it('does not query for a row with no address', async () => {
    const store = new FakeStore();
    const rule = new SuppressionRule(store);

    const outcomes = await rule.evaluateMany([context('r1', 'EMAIL')]);

    expect(outcomes).toEqual([null]);
    expect(store.queries).toEqual([]);
  });

  it('evaluates one context as a batch of one', async () => {
    const store = new FakeStore();
    const rule = new SuppressionRule(store);
    store.suppressed.add('a@example.com');

    await expect(
      rule.evaluate(context('r1', 'EMAIL', { email: 'a@example.com' })),
    ).resolves.toEqual({ action: 'SKIP', reason: 'recipient is on the suppression list' });
  });
});
