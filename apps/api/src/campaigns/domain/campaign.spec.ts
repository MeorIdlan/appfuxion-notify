import { describe, expect, it } from 'vitest';

import { Campaign } from './campaign.js';
import { TenantId } from './tenant-id.js';

const tenantId = TenantId.create('6b17db32-f358-45c1-8a4f-0d5c3c5f0f11');

function campaign(overrides: Partial<Parameters<typeof Campaign.create>[0]> = {}): Campaign {
  return Campaign.create({
    tenantId,
    name: 'Winter sale',
    channel: 'EMAIL',
    template: 'Hello {{name}}',
    ...overrides,
  });
}

describe('Campaign', () => {
  it('starts scheduled with zero counts and the values it was given', () => {
    const created = campaign({ id: 'c1' });
    const snapshot = created.toSnapshot();

    expect(snapshot).toMatchObject({
      id: 'c1',
      tenantId: tenantId.value,
      name: 'Winter sale',
      channel: 'EMAIL',
      status: 'SCHEDULED',
      totalRecipients: 0,
      sentCount: 0,
      failedCount: 0,
    });
    expect(snapshot.scheduleTime).toBeNull();
  });

  it('generates an id when none is supplied', () => {
    expect(campaign().id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('keeps a schedule time when given one', () => {
    const scheduleTime = new Date('2026-12-09T08:00:00.000Z');

    expect(campaign({ scheduleTime }).toSnapshot().scheduleTime).toEqual(scheduleTime);
  });

  it('trims the template and rejects an empty one', () => {
    expect(campaign({ template: '  Hi  ' }).template).toBe('Hi');
    expect(() => campaign({ template: '   ' })).toThrow(/template/);
  });

  it('rejects an unknown channel', () => {
    expect(() => campaign({ channel: 'FAX' })).toThrow(/channel/);
  });

  it('derives a key that is stable for the same recipient', () => {
    const created = campaign({ id: 'c1' });

    expect(created.idempotencyKeyFor('r1')).toBe(created.idempotencyKeyFor('r1'));
    expect(created.idempotencyKeyFor('r1')).toHaveLength(64);
  });

  it('derives a different key per recipient, channel and template', () => {
    const base = campaign({ id: 'c1' });

    expect(base.idempotencyKeyFor('r1')).not.toBe(base.idempotencyKeyFor('r2'));
    expect(base.idempotencyKeyFor('r1')).not.toBe(
      campaign({ id: 'c1', channel: 'SMS' }).idempotencyKeyFor('r1'),
    );
    expect(base.idempotencyKeyFor('r1')).not.toBe(
      campaign({ id: 'c1', template: 'Other' }).idempotencyKeyFor('r1'),
    );
  });

  it('accumulates accepted recipients and delivery outcomes', () => {
    const created = campaign();

    created.recordAccepted(3);
    created.recordAccepted(2);
    created.recordDelivery(4, 1);

    expect(created.totalRecipients).toBe(5);
    expect(created.sentCount).toBe(4);
    expect(created.failedCount).toBe(1);
    expect(created.currentStatus).toBe('SCHEDULED');
  });

  it('moves to a terminal status when told to', () => {
    const created = campaign();

    created.complete();
    expect(created.currentStatus).toBe('COMPLETED');

    created.fail();
    expect(created.currentStatus).toBe('FAILED');
  });
});
