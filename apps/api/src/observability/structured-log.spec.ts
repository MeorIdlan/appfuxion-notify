import type { Logger } from '@nestjs/common';

import { logEvent, type LogValue } from './structured-log.js';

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
});
