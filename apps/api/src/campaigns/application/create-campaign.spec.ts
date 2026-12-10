import { Readable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import type { Campaign } from '../domain/campaign.js';
import { TenantId } from '../../shared/domain/tenant-id.js';
import { TenantDirectory } from '../../shared/application/tenant-directory.js';
import type { CampaignRuleContext, NotificationRuleContext } from '../../rules/domain/contexts.js';
import { CreditCheckRule } from '../../rules/domain/credit-check.rule.js';
import { QuotaStore, type TenantQuota } from '../../rules/application/quota.store.js';
import { RuleEngine, type Rule, type RuleDecision } from '../../rules/domain/rule.js';
import { CsvRecipientParser } from '../infrastructure/csv-recipient-parser.js';
import { deliveryConfig } from '../../delivery/delivery.config.js';
import { CampaignBacklogExceeded } from './campaign-backlog-exceeded.js';
import { CreateCampaign, type CreateCampaignCommand } from './create-campaign.js';
import type { CampaignPageResult } from './campaign-page.js';
import { CampaignRepository, type BatchWriteResult } from './ports.js';

const tenantId = TenantId.create('6b17db32-f358-45c1-8a4f-0d5c3c5f0f11');

class FakeRepository extends CampaignRepository {
  readonly created: Campaign[] = [];
  readonly batches: number[] = [];
  readonly decisions: (readonly RuleDecision[])[] = [];
  finished: Campaign | null = null;
  discarded: string[] = [];
  failOnAppend: Error | null = null;
  inFlight = 0;

  create(campaign: Campaign): Promise<void> {
    this.created.push(campaign);
    return Promise.resolve();
  }

  appendBatch(
    _campaign: Campaign,
    rows: { recipientId: string }[],
    _correlationId?: string | null,
    decisions: readonly RuleDecision[] = [],
  ): Promise<BatchWriteResult> {
    if (this.failOnAppend) {
      return Promise.reject(this.failOnAppend);
    }
    this.batches.push(rows.length);
    this.decisions.push(decisions);
    return Promise.resolve({ recipients: rows.length, jobs: rows.length });
  }

  finish(campaign: Campaign): Promise<void> {
    this.finished = campaign;
    return Promise.resolve();
  }

  discard(campaignId: string): Promise<void> {
    this.discarded.push(campaignId);
    return Promise.resolve();
  }

  findPage(): Promise<CampaignPageResult> {
    return Promise.resolve({ items: [], total: 0 });
  }

  countInFlight(): Promise<number> {
    return Promise.resolve(this.inFlight);
  }

  findDetails(): Promise<null> {
    return Promise.resolve(null);
  }

  requeueFailures(): Promise<null> {
    return Promise.resolve(null);
  }
}

function command(
  rows: string[],
  overrides: Partial<CreateCampaignCommand> = {},
): CreateCampaignCommand {
  return {
    tenantId,
    metadata: { name: 'Winter sale', channel: 'EMAIL', template: 'Hello {{name}}' },
    csv: Readable.from([['recipientId,email,phone', ...rows].join('\n')]),
    correlationId: 'corr-1',
    ...overrides,
  };
}

class FakeTenants extends TenantDirectory {
  timezone: string | null = 'Asia/Kuala_Lumpur';

  findByIdentifier(): Promise<TenantId | null> {
    return Promise.resolve(tenantId);
  }

  findTimezone(): Promise<string | null> {
    return Promise.resolve(this.timezone);
  }
}

class FakeQuota extends QuotaStore {
  quota: TenantQuota = { monthlyMessageLimit: 0, remainingCredits: 0, usedThisMonth: 0 };
  reads = 0;

  read(): Promise<TenantQuota> {
    this.reads += 1;
    return Promise.resolve(this.quota);
  }
}

function useCase(
  repository: FakeRepository,
  rules: Rule<NotificationRuleContext>[] = [],
  campaignRules: Rule<CampaignRuleContext>[] = [],
  quota = new FakeQuota(),
  config = deliveryConfig({}),
) {
  return new CreateCampaign(
    repository,
    new CsvRecipientParser(),
    new FakeTenants(),
    quota,
    new RuleEngine<CampaignRuleContext>(campaignRules),
    new RuleEngine<NotificationRuleContext>(rules),
    config,
  );
}

describe('CreateCampaign', () => {
  it('creates the campaign, writes every batch and finishes with the real counts', async () => {
    const repository = new FakeRepository();
    const rows = Array.from({ length: 5 }, (_, index) => `r${index},p${index}@example.com,`);

    const snapshot = await useCase(repository).execute(command(rows));

    expect(repository.created).toHaveLength(1);
    expect(repository.batches).toEqual([5]);
    expect(repository.finished?.id).toBe(snapshot.id);
    expect(snapshot).toMatchObject({
      tenantId: tenantId.value,
      name: 'Winter sale',
      channel: 'EMAIL',
      status: 'SCHEDULED',
      totalRecipients: 5,
    });
  });

  it('counts only the recipients the store actually inserted', async () => {
    const repository = new FakeRepository();
    repository.appendBatch = () => Promise.resolve({ recipients: 2, jobs: 2 });

    const snapshot = await useCase(repository).execute(
      command(['r1,p1@example.com,', 'r2,p2@example.com,', 'r3,p3@example.com,']),
    );

    expect(snapshot.totalRecipients).toBe(2);
  });

  it('rejects a file with no recipient rows and leaves nothing behind', async () => {
    const repository = new FakeRepository();
    const csv = Readable.from(['recipientId,email,phone\n']);

    await expect(useCase(repository).execute(command([], { csv }))).rejects.toThrow(
      /at least one recipient/,
    );
    expect(repository.discarded).toEqual([repository.created[0]?.id]);
    expect(repository.finished).toBeNull();
  });

  it('discards the campaign when a row is invalid', async () => {
    const repository = new FakeRepository();

    await expect(
      useCase(repository).execute(command(['r1,p1@example.com,', 'r2,not-an-email,'])),
    ).rejects.toThrow(/line 3/);
    expect(repository.discarded).toHaveLength(1);
  });

  it('discards the campaign when the store fails mid-stream', async () => {
    const repository = new FakeRepository();
    repository.failOnAppend = new Error('connection reset');

    await expect(useCase(repository).execute(command(['r1,p1@example.com,']))).rejects.toThrow(
      'connection reset',
    );
    expect(repository.discarded).toHaveLength(1);
  });

  it('drops a past schedule time but keeps a future one', async () => {
    const repository = new FakeRepository();
    const past = await useCase(repository).execute(
      command(['r1,p1@example.com,'], {
        metadata: {
          name: 'Past',
          channel: 'EMAIL',
          template: 'T',
          scheduleTime: '2020-01-01T00:00:00.000Z',
        },
      }),
    );
    const future = await useCase(repository).execute(
      command(['r1,p1@example.com,'], {
        metadata: {
          name: 'Future',
          channel: 'EMAIL',
          template: 'T',
          scheduleTime: '2999-01-01T00:00:00.000Z',
        },
      }),
    );

    expect(past.scheduleTime).toBeNull();
    expect(future.scheduleTime).toEqual(new Date('2999-01-01T00:00:00.000Z'));
  });

  it('rejects a schedule time that is not a date', async () => {
    const repository = new FakeRepository();

    await expect(
      useCase(repository).execute(
        command(['r1,p1@example.com,'], {
          metadata: { name: 'X', channel: 'EMAIL', template: 'T', scheduleTime: 'next tuesday' },
        }),
      ),
    ).rejects.toThrow(/scheduleTime/);
    expect(repository.created).toHaveLength(0);
  });

  it('hands every row its rule decision and still counts the recipient', async () => {
    const repository = new FakeRepository();
    const skipSecond: Rule<NotificationRuleContext> = {
      name: 'suppression',
      evaluate: (context) =>
        context.recipient.recipientId === 'r2'
          ? { action: 'SKIP', reason: 'recipient opted out' }
          : null,
    };

    const snapshot = await useCase(repository, [skipSecond]).execute(
      command(['r1,p1@example.com,', 'r2,p2@example.com,', 'r3,p3@example.com,']),
    );

    expect(repository.decisions).toHaveLength(1);
    expect(repository.decisions[0]?.map((decision) => decision.action)).toEqual([
      'ALLOW',
      'SKIP',
      'ALLOW',
    ]);
    expect(repository.decisions[0]?.[1]).toMatchObject({ rule: 'suppression' });
    expect(snapshot.totalRecipients).toBe(3);
  });

  it('fails the upload when a rule cannot decide', async () => {
    const repository = new FakeRepository();
    const broken: Rule<NotificationRuleContext> = {
      name: 'broken',
      evaluate: () => Promise.reject(new Error('suppression store unavailable')),
    };

    await expect(
      useCase(repository, [broken]).execute(command(['r1,p1@example.com,'])),
    ).rejects.toThrow('suppression store unavailable');
    expect(repository.discarded).toHaveLength(1);
    expect(repository.finished).toBeNull();
  });

  it('gives a row without a zone the tenant zone and passes the transaction flag to rules', async () => {
    const repository = new FakeRepository();
    const seen: NotificationRuleContext[] = [];
    const spy: Rule<NotificationRuleContext> = {
      name: 'spy',
      evaluate: (context) => {
        seen.push(context);
        return null;
      },
    };

    const snapshot = await useCase(repository, [spy]).execute(
      command(['r1,p1@example.com,'], {
        metadata: {
          name: 'Password reset',
          channel: 'EMAIL',
          template: 'Hello {{recipientId}}',
          transactional: 'true',
        },
      }),
    );

    expect(seen[0]?.recipient.timezone).toBe('Asia/Kuala_Lumpur');
    expect(seen[0]?.transactional).toBe(true);
    expect(snapshot.transactional).toBe(true);
  });

  it('keeps the row own zone when the CSV names one', async () => {
    const repository = new FakeRepository();
    const seen: NotificationRuleContext[] = [];
    const spy: Rule<NotificationRuleContext> = {
      name: 'spy',
      evaluate: (context) => {
        seen.push(context);
        return null;
      },
    };

    await useCase(repository, [spy]).execute(
      command([], {
        csv: Readable.from([
          'recipientId,email,phone,timezone\nr1,p1@example.com,,America/New_York',
        ]),
      }),
    );

    expect(seen[0]?.recipient.timezone).toBe('America/New_York');
    expect(seen[0]?.transactional).toBe(false);
  });

  it('rejects a transactional value it cannot read', async () => {
    const repository = new FakeRepository();

    await expect(
      useCase(repository).execute(
        command(['r1,p1@example.com,'], {
          metadata: { name: 'X', channel: 'EMAIL', template: 'T', transactional: 'ture' },
        }),
      ),
    ).rejects.toThrow(/transactional/);
    expect(repository.created).toHaveLength(0);
  });

  it('refuses an exhausted tenant before creating the campaign', async () => {
    const repository = new FakeRepository();
    const quota = new FakeQuota();
    quota.quota = { monthlyMessageLimit: 5, remainingCredits: 0, usedThisMonth: 5 };

    await expect(
      useCase(repository, [], [new CreditCheckRule()], quota).execute(
        command(['r1,p1@example.com,']),
      ),
    ).rejects.toThrow(/no message quota left/);
    expect(repository.created).toHaveLength(0);
    expect(repository.discarded).toEqual([]);
  });

  it('refuses a batch that would grow past the remaining quota', async () => {
    const repository = new FakeRepository();
    const quota = new FakeQuota();
    quota.quota = { monthlyMessageLimit: 2, remainingCredits: 0, usedThisMonth: 0 };

    await expect(
      useCase(repository, [], [new CreditCheckRule()], quota).execute(
        command(['r1,p1@example.com,', 'r2,p2@example.com,', 'r3,p3@example.com,']),
      ),
    ).rejects.toThrow(/needs 3 messages but only 2 remain/);
    expect(repository.created).toHaveLength(1);
    expect(repository.discarded).toEqual([repository.created[0]?.id]);
    expect(repository.finished).toBeNull();
  });

  it('accepts an upload that exactly fills the quota and reads it once', async () => {
    const repository = new FakeRepository();
    const quota = new FakeQuota();
    quota.quota = { monthlyMessageLimit: 2, remainingCredits: 0, usedThisMonth: 0 };

    const snapshot = await useCase(repository, [], [new CreditCheckRule()], quota).execute(
      command(['r1,p1@example.com,', 'r2,p2@example.com,']),
    );

    expect(snapshot.totalRecipients).toBe(2);
    expect(quota.reads).toBe(1);
    expect(repository.finished).not.toBeNull();
  });

  it('refuses an upload when the tenant backlog is beyond what the platform will drain', async () => {
    const repository = new FakeRepository();
    // 95/min sustained (rate 100 minus a burst of 5) x 1 account x 10 minutes = 950 in flight.
    const config = deliveryConfig({ DELIVERY_MAX_BACKLOG_MINUTES: '10' });
    repository.inFlight = 1_500;

    await expect(
      useCase(repository, [], [], new FakeQuota(), config).execute(command(['r1,p1@example.com,'])),
    ).rejects.toBeInstanceOf(CampaignBacklogExceeded);

    expect(repository.created).toEqual([]);
    expect(repository.discarded).toEqual([]);
  });

  it('refuses nothing while the tenant backlog still fits the bound', async () => {
    const repository = new FakeRepository();
    const config = deliveryConfig({ DELIVERY_MAX_BACKLOG_MINUTES: '10' });
    repository.inFlight = 900;

    const snapshot = await useCase(repository, [], [], new FakeQuota(), config).execute(
      command(['r1,p1@example.com,']),
    );

    expect(snapshot.totalRecipients).toBe(1);
    expect(repository.created).toHaveLength(1);
  });

  it('states how long the caller should wait before retrying', () => {
    const error = new CampaignBacklogExceeded(4_000, 1_000, 100);

    // 3,000 messages over the bound at 100/min is 30 minutes.
    expect(error.retryAfterSeconds).toBe(1_800);
    expect(error.message).toMatch(/4,000 messages in flight/);
  });
});
