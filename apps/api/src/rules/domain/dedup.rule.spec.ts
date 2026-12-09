import { describe, expect, it } from 'vitest';

import { DedupStore } from '../application/dedup.store.js';
import type { NotificationRuleContext } from './contexts.js';
import { DedupRule, dedupKey } from './dedup.rule.js';

class FakeDedup extends DedupStore {
  readonly claims: { key: string; jobId: string }[] = [];
  readonly held = new Map<string, string>();
  fail: Error | null = null;

  claim(key: string, jobId: string): Promise<boolean> {
    this.claims.push({ key, jobId });

    if (this.fail !== null) {
      return Promise.reject(this.fail);
    }

    const existing = this.held.get(key);

    if (existing !== undefined && existing !== jobId) {
      return Promise.resolve(false);
    }

    this.held.set(key, jobId);
    return Promise.resolve(true);
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

function context(overrides: Partial<NotificationRuleContext> = {}): NotificationRuleContext {
  return {
    tenantId: 'tenant-1',
    campaignId: 'campaign-1',
    jobId: 'job-1',
    attempt: 1,
    channel: 'EMAIL',
    recipient: { recipientId: 'r1', email: 'r1@example.com', phone: null, timezone: 'UTC' },
    template: 'Hello {{recipientId}}',
    body: 'Hello r1',
    transactional: false,
    now: new Date('2026-12-09T12:00:00Z'),
    ...overrides,
  };
}

describe('DedupRule', () => {
  it('lets the first message through', async () => {
    const store = new FakeDedup();
    const rule = new DedupRule(store);

    await expect(rule.evaluate(context())).resolves.toBeNull();
    expect(store.claims).toHaveLength(1);
  });

  it('discards an identical message from another job inside the window', async () => {
    const store = new FakeDedup();
    const rule = new DedupRule(store);

    await rule.evaluate(context());
    const second = await rule.evaluate(context({ jobId: 'job-2', campaignId: 'campaign-2' }));

    expect(second).toEqual({
      action: 'DISCARD',
      reason: 'the same message was sent in the last 5 minutes',
    });
  });

  it('lets the same job try again: a retry is not a duplicate', async () => {
    const store = new FakeDedup();
    const rule = new DedupRule(store);

    await rule.evaluate(context());
    await expect(rule.evaluate(context({ attempt: 2 }))).resolves.toBeNull();
  });

  it('treats a different template or tenant as a different message', async () => {
    const store = new FakeDedup();
    const rule = new DedupRule(store);

    await rule.evaluate(context());
    await expect(rule.evaluate(context({ jobId: 'job-2', template: 'Other' }))).resolves.toBeNull();
    await expect(
      rule.evaluate(context({ jobId: 'job-3', tenantId: 'tenant-2' })),
    ).resolves.toBeNull();
  });

  it('does nothing at ingest, where no send exists yet', async () => {
    const store = new FakeDedup();
    const rule = new DedupRule(store);

    await expect(rule.evaluate(context({ jobId: null }))).resolves.toBeNull();
    expect(store.claims).toEqual([]);
  });

  it('fails open when the dedup store is unavailable', async () => {
    const store = new FakeDedup();
    store.fail = new Error('redis down');
    const rule = new DedupRule(store);

    await expect(rule.evaluate(context())).resolves.toBeNull();
  });

  it('builds the key from the exact message', () => {
    const base = dedupKey(context());

    expect(base).toMatch(/^notify:dedup:[0-9a-f]{64}$/);
    expect(dedupKey(context({ template: 'Other' }))).not.toBe(base);
    expect(dedupKey(context({ body: 'Hello r1!' }))).not.toBe(base);
    expect(dedupKey(context({ jobId: 'job-2' }))).toBe(base);
  });
});
