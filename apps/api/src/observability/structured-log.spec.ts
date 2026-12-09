import type { Logger } from '@nestjs/common';

import { logEvent, maskMessage, redactPii, type LogValue } from './structured-log.js';

describe('logEvent', () => {
  function capture(event: string, fields?: Record<string, LogValue>) {
    const calls: { kind: 'log' | 'warn'; line: string }[] = [];
    const logger = {
      log: (line: string) => calls.push({ kind: 'log', line }),
      warn: (line: string) => calls.push({ kind: 'warn', line }),
    } as unknown as Logger;

    logEvent(logger, event, fields);

    expect(calls).toHaveLength(1);
    const call = calls[0];
    return { kind: call?.kind, payload: JSON.parse(call?.line ?? '') as Record<string, unknown> };
  }

  it('writes one JSON line carrying the event and its fields', () => {
    const { kind, payload } = capture('campaign.ingest.completed', {
      tenantId: 't1',
      campaignId: 'c1',
      correlationId: 'corr',
      rows: 3,
    });

    expect(kind).toBe('log');
    expect(payload).toEqual({
      event: 'campaign.ingest.completed',
      tenantId: 't1',
      campaignId: 'c1',
      correlationId: 'corr',
      rows: 3,
    });
  });

  it('drops undefined fields rather than serialising nulls the caller did not set', () => {
    const { payload } = capture('campaign.ingest.failed', {
      campaignId: 'c1',
      reason: undefined,
      status: 'FAILED',
    });

    expect(payload).toEqual({
      event: 'campaign.ingest.failed',
      campaignId: 'c1',
      status: 'FAILED',
    });
  });

  it('logs failures at warn level', () => {
    const { kind } = capture('campaign.ingest.failed', { campaignId: 'c1' });

    expect(kind).toBe('warn');
  });

  it('masks an email address in any field (FR-27)', () => {
    const { payload } = capture('delivery.failed', { recipient: 'person@example.com' });

    expect(payload.recipient).toBe('p***@example.com');
  });

  it('masks a phone number down to its last two digits', () => {
    const { payload } = capture('delivery.failed', {
      phone: '+60 12-345 6789',
      recipient: '+60123456789',
    });

    expect(payload.phone).toBe('*********89');
    expect(payload.recipient).toBe('*********89');
  });

  it('masks an address embedded in a free-text reason', () => {
    const { payload } = capture('delivery.failed', {
      reason: 'provider refused person@example.com and +60123456789',
    });

    expect(payload.reason).toBe('provider refused p***@example.com and *********89');
  });

  it('reduces a message body to a hash and a length, never the text', () => {
    const { payload } = capture('provider.message.accepted', {
      body: 'Your parcel is at the door',
      subject: 'Delivery update',
      message: 'raw text',
    });

    expect(payload.body).toMatch(/^sha256:[0-9a-f]{12} length:26$/);
    expect(payload.subject).toMatch(/^sha256:[0-9a-f]{12} length:15$/);
    expect(payload.message).toMatch(/^sha256:[0-9a-f]{12} length:8$/);
    expect(JSON.stringify(payload)).not.toMatch(/parcel|Delivery update|raw text/);
  });

  it('keeps identifiers and timestamps readable', () => {
    const tenantId = '3f6c1e6e-2a1d-4b4a-9a7e-5c0b8d9e1f22';
    const at = '2026-12-09T12:00:00.000Z';
    const { payload } = capture('delivery.sent', { tenantId, scheduledAt: at, day: '2026-12-09' });

    expect(payload).toEqual({
      event: 'delivery.sent',
      tenantId,
      scheduledAt: at,
      day: '2026-12-09',
    });
  });

  it('exposes the same redaction for a caller that builds its own line', () => {
    expect(redactPii('mail person@example.com')).toBe('mail p***@example.com');
    expect(maskMessage('abc')).toBe(`sha256:${'ba7816bf8f01'} length:3`);
  });
});
