import { describe, expect, it } from 'vitest';
import type { NotificationRuleContext } from './contexts.js';
import { localTime, nextLocalHour } from './local-time.js';
import { QuietHoursRule } from './quiet-hours.rule.js';

function context(
  now: string,
  overrides: Partial<NotificationRuleContext> = {},
): NotificationRuleContext {
  return {
    tenantId: 'tenant-1',
    campaignId: 'campaign-1',
    jobId: 'job-1',
    attempt: 1,
    channel: 'SMS',
    recipient: {
      recipientId: 'r1',
      email: null,
      phone: '+60123456789',
      timezone: 'Asia/Kuala_Lumpur',
    },
    template: 'Hello {{recipientId}}',
    body: 'Hello r1',
    transactional: false,
    now: new Date(now),
    ...overrides,
  };
}

describe('localTime', () => {
  it('reads the wall clock in the zone', () => {
    expect(localTime('Asia/Kuala_Lumpur', new Date('2026-12-09T14:30:00Z'))).toEqual({
      year: 2026,
      month: 12,
      day: 9,
      hour: 22,
      minute: 30,
    });
  });

  it('finds the next local hour across midnight', () => {
    expect(nextLocalHour('Asia/Kuala_Lumpur', new Date('2026-12-09T14:30:00Z'), 8)).toEqual(
      new Date('2026-12-10T00:00:00Z'),
    );
  });

  it('keeps the wall clock across a DST change', () => {
    // New York springs forward on 2026-03-08 at 02:00 (05:00 -> 06:00 UTC local offset -5 -> -4).
    // 22:00 on 7 March is 03:00Z on 8 March; the next 08:00 local is 12:00Z, not 13:00Z.
    expect(nextLocalHour('America/New_York', new Date('2026-03-08T03:00:00Z'), 8)).toEqual(
      new Date('2026-03-08T12:00:00Z'),
    );
  });
});

describe('QuietHoursRule', () => {
  const rule = new QuietHoursRule();

  it('delays an SMS at 22:00 local until 08:00 the next morning', () => {
    expect(rule.evaluate(context('2026-12-09T14:30:00Z'))).toEqual({
      action: 'DELAY',
      reason: 'quiet hours (22:00-08:00) in Asia/Kuala_Lumpur',
      delayUntil: new Date('2026-12-10T00:00:00Z'),
    });
  });

  it('delays at 07:59 local until 08:00 the same morning', () => {
    expect(rule.evaluate(context('2026-12-09T23:59:00Z'))).toMatchObject({
      action: 'DELAY',
      delayUntil: new Date('2026-12-10T00:00:00Z'),
    });
  });

  it('sends at 08:00 local', () => {
    expect(rule.evaluate(context('2026-12-10T00:00:00Z'))).toBeNull();
  });

  it('sends at 21:59 local', () => {
    expect(rule.evaluate(context('2026-12-09T13:59:00Z'))).toBeNull();
  });

  it('delays push as well as SMS', () => {
    expect(
      rule.evaluate(
        context('2026-12-09T14:30:00Z', {
          channel: 'PUSH',
          recipient: {
            recipientId: 'device-1',
            email: null,
            phone: null,
            timezone: 'Asia/Kuala_Lumpur',
          },
        }),
      ),
    ).toMatchObject({ action: 'DELAY' });
  });

  it('never delays email', () => {
    expect(
      rule.evaluate(
        context('2026-12-09T14:30:00Z', {
          channel: 'EMAIL',
          recipient: {
            recipientId: 'r1',
            email: 'r1@example.com',
            phone: null,
            timezone: 'Asia/Kuala_Lumpur',
          },
        }),
      ),
    ).toBeNull();
  });

  it('never delays a transactional campaign', () => {
    expect(rule.evaluate(context('2026-12-09T14:30:00Z', { transactional: true }))).toBeNull();
  });

  it('measures the window in the recipient zone, not the server zone', () => {
    // The same 03:30Z instant is 22:30 in New York (quiet) and 11:30 in Kuala Lumpur (not).
    const at = '2026-12-10T03:30:00Z';

    expect(
      rule.evaluate(
        context(at, {
          recipient: {
            recipientId: 'r1',
            email: null,
            phone: '+12125550100',
            timezone: 'America/New_York',
          },
        }),
      ),
    ).toMatchObject({ action: 'DELAY', delayUntil: new Date('2026-12-10T13:00:00Z') });

    expect(rule.evaluate(context(at))).toBeNull();
  });

  it('fails open for a zone it cannot resolve', () => {
    expect(
      rule.evaluate(
        context('2026-12-09T14:30:00Z', {
          recipient: {
            recipientId: 'r1',
            email: null,
            phone: '+60123456789',
            timezone: 'Mars/Olympus',
          },
        }),
      ),
    ).toBeNull();
  });
});
