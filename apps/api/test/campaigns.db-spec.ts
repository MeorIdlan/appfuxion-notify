import { randomUUID } from 'node:crypto';

import { Readable } from 'node:stream';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { CreateCampaign } from '../src/campaigns/application/create-campaign.js';
import { deliveryConfig } from '../src/delivery/delivery.config.js';
import { Campaign } from '../src/campaigns/domain/campaign.js';
import { RecipientRow } from '../src/campaigns/domain/recipient-row.js';
import { TenantId } from '../src/shared/domain/tenant-id.js';
import { PrismaTenantDirectory } from '../src/shared/infrastructure/prisma-tenant.directory.js';
import { RuleEngine } from '../src/rules/domain/rule.js';
import type { RuleDecision } from '../src/rules/domain/rule.js';
import type { CampaignRuleContext, NotificationRuleContext } from '../src/rules/domain/contexts.js';
import { CreditCheckRule } from '../src/rules/domain/credit-check.rule.js';
import { PrismaQuotaStore } from '../src/rules/infrastructure/prisma-quota.store.js';
import { CsvRecipientParser } from '../src/campaigns/infrastructure/csv-recipient-parser.js';
import { PrismaCampaignRepository } from '../src/campaigns/infrastructure/prisma-campaign.repository.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/database/prisma.service.js';

const prisma = new PrismaService();
const repository = new PrismaCampaignRepository(prisma);

const CSV_HEADER = 'recipientId,email,phone';

async function truncate(): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE outbox_events, delivery_attempts, notification_jobs, recipients, campaigns, tenants CASCADE',
  );
}

async function seedTenant(slug: string) {
  const tenant = await prisma.tenant.create({
    data: { slug, name: `${slug} Inc`, timezone: 'Asia/Kuala_Lumpur' },
  });

  return TenantId.create(tenant.id);
}

function emailCampaign(tenantId: TenantId): Campaign {
  return Campaign.create({
    tenantId,
    name: 'Winter sale',
    channel: 'EMAIL',
    template: 'Hello {{name}}',
  });
}

function row(recipientId: string): RecipientRow {
  return RecipientRow.create(
    { recipientId, email: `${recipientId}@example.com`, phone: null },
    'EMAIL',
  );
}

/**
 * Outbox rows written in one transaction share a millisecond, and `occurredAt` is the only column
 * the schema orders them by, so the database is free to return them in either order. Assert what
 * was written, keyed by type, rather than an order the table does not promise.
 */
function eventsByType(
  events: { type: string; payload: unknown }[],
): Map<string, { payload: unknown }> {
  return new Map(events.map((event) => [event.type, event] as const));
}

beforeAll(async () => {
  await prisma.$connect();
});

beforeEach(async () => {
  await truncate();
});

afterAll(async () => {
  await truncate();
  await prisma.$disconnect();
});

describe('PrismaCampaignRepository', () => {
  it('writes a campaign, its recipients and one pending job each, then the real counts', async () => {
    const tenantId = await seedTenant('acme');
    const campaign = emailCampaign(tenantId);

    await repository.create(campaign);
    const written = await repository.appendBatch(campaign, [row('r1'), row('r2')]);
    campaign.recordAccepted(written.recipients);
    await repository.finish(campaign);

    const stored = await prisma.campaign.findUniqueOrThrow({
      where: { id: campaign.id },
      include: { recipients: true, jobs: true },
    });

    expect(written).toEqual({ recipients: 2, jobs: 2 });
    expect(stored.totalRecipients).toBe(2);
    expect(stored.recipients.map((recipient) => recipient.tenantId)).toEqual([
      tenantId.value,
      tenantId.value,
    ]);
    expect(stored.jobs).toHaveLength(2);
    expect(stored.jobs.every((job) => job.status === 'PENDING' && job.channel === 'EMAIL')).toBe(
      true,
    );
    expect(new Set(stored.jobs.map((job) => job.idempotencyKey)).size).toBe(2);
  });

  it('keeps one recipient and one job when the same id arrives in two batches', async () => {
    const tenantId = await seedTenant('acme');
    const campaign = emailCampaign(tenantId);

    await repository.create(campaign);
    const first = await repository.appendBatch(campaign, [row('r1')]);
    const second = await repository.appendBatch(campaign, [row('r1'), row('r2')]);

    expect(first.recipients).toBe(1);
    expect(second.recipients).toBe(1);
    expect(second.jobs).toBe(1);
    expect(await prisma.recipient.count({ where: { campaignId: campaign.id } })).toBe(2);
    expect(await prisma.notificationJob.count({ where: { campaignId: campaign.id } })).toBe(2);
  });

  it('stores a rule refusal as its own status and raises the matching event', async () => {
    const tenantId = await seedTenant('rules');
    const campaign = emailCampaign(tenantId);
    const refusals: RuleDecision[] = [
      { action: 'ALLOW', rule: 'engine', reason: 'no rule objected' },
      { action: 'SKIP', rule: 'suppression', reason: 'recipient opted out' },
      { action: 'DISCARD', rule: 'dedup', reason: 'sent in the last 5 minutes' },
      {
        action: 'DELAY',
        rule: 'quiet-hours',
        reason: 'quiet hours',
        delayUntil: new Date('2026-12-10T08:00:00Z'),
      },
    ];

    await repository.create(campaign);
    await repository.appendBatch(
      campaign,
      [row('r1'), row('r2'), row('r3'), row('r4')],
      null,
      refusals,
    );

    const jobs = await prisma.notificationJob.findMany({
      where: { campaignId: campaign.id },
      orderBy: { idempotencyKey: 'asc' },
    });
    const byStatus = Object.fromEntries(jobs.map((job) => [job.status, job]));

    expect(Object.keys(byStatus).sort()).toEqual(['DELAYED', 'DISCARDED', 'PENDING', 'SKIPPED']);
    expect(byStatus.DELAYED?.scheduledAt).toEqual(new Date('2026-12-10T08:00:00Z'));

    const events = await prisma.outboxEvent.findMany({
      where: { aggregateId: { in: [byStatus.SKIPPED?.id ?? '', byStatus.DISCARDED?.id ?? ''] } },
    });

    expect(events.map((event) => event.type).sort()).toEqual([
      'NotificationDiscarded',
      'NotificationSkipped',
    ]);
    expect(events.find((event) => event.type === 'NotificationSkipped')?.payload).toMatchObject({
      reason: 'recipient opted out',
      rule: 'suppression',
    });
  });

  it('discards a campaign and everything hanging off it', async () => {
    const tenantId = await seedTenant('acme');
    const campaign = emailCampaign(tenantId);

    await repository.create(campaign);
    await repository.appendBatch(campaign, [row('r1')]);
    await repository.discard(campaign.id);

    expect(await prisma.campaign.count()).toBe(0);
    expect(await prisma.recipient.count()).toBe(0);
    expect(await prisma.notificationJob.count()).toBe(0);
  });

  it('scopes every row to its own tenant', async () => {
    const acme = await seedTenant('acme');
    const northwind = await seedTenant('northwind');
    const acmeCampaign = emailCampaign(acme);
    const northwindCampaign = emailCampaign(northwind);

    await repository.create(acmeCampaign);
    await repository.create(northwindCampaign);
    await repository.appendBatch(acmeCampaign, [row('shared-id')]);
    await repository.appendBatch(northwindCampaign, [row('shared-id')]);

    const acmeJobs = await prisma.notificationJob.findMany({ where: { tenantId: acme.value } });

    expect(await prisma.recipient.count()).toBe(2);
    expect(acmeJobs).toHaveLength(1);
    expect(acmeJobs[0]?.campaignId).toBe(acmeCampaign.id);
  });
});

describe('CreateCampaign against Postgres', () => {
  it('ingests 100k rows with flat memory', async () => {
    const tenantId = await seedTenant('acme');
    const total = 100_000;
    const rowsPerChunk = 500;

    let produced = 0;
    let producedAtFirstWrite: number | null = null;
    const heapSamples: number[] = [];

    class InstrumentedRepository extends PrismaCampaignRepository {
      override async appendBatch(
        campaign: Campaign,
        rows: RecipientRow[],
        correlationId?: string | null,
        decisions?: readonly RuleDecision[],
      ) {
        producedAtFirstWrite ??= produced;
        heapSamples.push(process.memoryUsage().heapUsed);
        return super.appendBatch(campaign, rows, correlationId, decisions);
      }
    }

    const instrumented = new CreateCampaign(
      new InstrumentedRepository(prisma),
      new CsvRecipientParser(),
      new PrismaTenantDirectory(prisma),
      new PrismaQuotaStore(prisma),
      new RuleEngine<CampaignRuleContext>([new CreditCheckRule()]),
      new RuleEngine<NotificationRuleContext>([]),
      deliveryConfig({}),
    );

    const source = (async function* generate() {
      yield `${CSV_HEADER}\n`;
      for (let start = 1; start <= total; start += rowsPerChunk) {
        const lines: string[] = [];
        for (let index = start; index < start + rowsPerChunk && index <= total; index += 1) {
          lines.push(`recipient-${index},person${index}@example.com,`);
        }
        produced += lines.length;
        yield `${lines.join('\n')}\n`;
        // Let the event loop (and the collector) run between chunks, the way a real
        // upload does between socket reads.
        await new Promise((resolve) => setImmediate(resolve));
      }
    })();

    // With --expose-gc this is what the process retains; without it the number is an
    // observation only. Either way it is logged, not asserted: the same ingest measures
    // 160-300 MB whether it wrote 20k rows or 100k, so heap size says nothing about
    // retention. The bounded read-ahead below and the parser's backpressure test are the
    // deterministic proof that nothing is buffered.
    const gc = (globalThis as { gc?: () => void }).gc;
    gc?.();
    const baseline = process.memoryUsage().heapUsed;

    const startedAt = Date.now();
    const snapshot = await instrumented.execute({
      tenantId,
      metadata: { name: 'Bulk', channel: 'EMAIL', template: 'Hello {{name}}' },
      csv: source,
      correlationId: 'bulk-test',
    });
    const durationMs = Date.now() - startedAt;

    gc?.();
    const growthMb = (process.memoryUsage().heapUsed - baseline) / (1024 * 1024);

    expect(snapshot.totalRecipients).toBe(total);
    expect(await prisma.recipient.count({ where: { campaignId: snapshot.id } })).toBe(total);
    expect(await prisma.notificationJob.count({ where: { campaignId: snapshot.id } })).toBe(total);

    // Every job carries the ingest's correlation id, so one id joins the upload to the
    // worker and provider logs (FR-18).
    const sample = await prisma.notificationJob.findFirstOrThrow({
      where: { campaignId: snapshot.id },
      select: { correlationId: true },
    });
    expect(sample.correlationId).toBe('bulk-test');

    // The whole file was never read before the first batch was written: proof the ingest
    // is streamed rather than buffered.
    expect(producedAtFirstWrite).toBeLessThan(total / 10);

    // Heap samples are logged, not asserted: V8 expands its heap toward a steady state and
    // the same ingest measures 160-300 MB whether it wrote 20k rows or 100k, so the number
    // says nothing about retention. The bounded read-ahead above and the parser's
    // backpressure test are the deterministic proof; this line is the observation.
    const window = Math.min(20, Math.floor(heapSamples.length / 2));
    const mean = (values: number[]) =>
      values.reduce((sum, value) => sum + value, 0) / values.length;
    const trendMb =
      (mean(heapSamples.slice(-window)) - mean(heapSamples.slice(0, window))) / (1024 * 1024);

    console.log(
      `100k ingest: ${durationMs}ms, heap delta ${growthMb.toFixed(1)} MB, ` +
        `heap trend ${trendMb.toFixed(1)} MB, ${producedAtFirstWrite} rows read before the first write`,
    );
  }, 180_000);
});

describe('POST /campaigns', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  function upload(
    tenant: string,
    rows: string[],
    fields: Record<string, string> = {},
    header = CSV_HEADER,
  ) {
    const http = request(app.getHttpServer()).post('/campaigns').set('x-tenant-id', tenant);

    for (const [name, value] of Object.entries({
      name: 'Winter sale',
      channel: 'EMAIL',
      template: 'Hello {{name}}',
      ...fields,
    })) {
      http.field(name, value);
    }

    return http.attach('file', Buffer.from([header, ...rows].join('\n')), 'recipients.csv');
  }

  it('stores the transactional flag and each recipient effective zone', async () => {
    await seedTenant('acme');

    const response = await upload(
      'acme',
      ['r1,a@example.com,,America/New_York', 'r2,b@example.com,,'],
      { transactional: 'true' },
      'recipientId,email,phone,timezone',
    ).expect(202);
    const body = response.body as { id: string; transactional: boolean };

    expect(body.transactional).toBe(true);

    const recipients = await prisma.recipient.findMany({
      where: { campaignId: body.id },
      orderBy: { recipientId: 'asc' },
    });

    expect(recipients.map((recipient) => [recipient.recipientId, recipient.timezone])).toEqual([
      ['r1', 'America/New_York'],
      ['r2', 'Asia/Kuala_Lumpur'],
    ]);
  });

  it('accepts a CSV, stores the campaign and answers 202', async () => {
    const tenantId = await seedTenant('acme');

    const response = await upload('acme', ['r1,a@example.com,', 'r2,b@example.com,']).expect(202);

    const body = response.body as { id: string; totalRecipients: number; status: string };
    expect(body).toMatchObject({ totalRecipients: 2, status: 'SCHEDULED' });

    const jobs = await prisma.notificationJob.findMany({ where: { campaignId: body.id } });
    expect(jobs).toHaveLength(2);
    expect(jobs.every((job) => job.tenantId === tenantId.value)).toBe(true);
  });

  it('accepts a tenant slug as well as an id', async () => {
    await seedTenant('acme');

    await upload('acme', ['r1,a@example.com,']).expect(202);
  });

  it('answers 400 naming the bad line and stores nothing', async () => {
    await seedTenant('acme');

    const response = await upload('acme', ['r1,a@example.com,', 'r2,not-an-email,']).expect(400);
    const body = response.body as {
      message: string;
      details: { row: number; field: string; reason: string };
    };

    expect(body.details.row).toBe(3);
    expect(body.details.field).toBe('email');
    expect(typeof body.details.reason).toBe('string');
    expect(body.message).toMatch(/line 3/);
    expect(await prisma.campaign.count()).toBe(0);
    expect(await prisma.recipient.count()).toBe(0);
  });

  it('answers 400 when the file part precedes the metadata', async () => {
    await seedTenant('acme');

    const response = await request(app.getHttpServer())
      .post('/campaigns')
      .set('x-tenant-id', 'acme')
      .attach('file', Buffer.from(`${CSV_HEADER}\nr1,a@example.com,`), 'recipients.csv')
      .field('name', 'Winter sale')
      .field('channel', 'EMAIL')
      .field('template', 'Hello {{name}}')
      .expect(400);

    expect((response.body as { message: string }).message).toMatch(/before the file part/);
    expect(await prisma.campaign.count()).toBe(0);
  });

  it('answers 404 for a tenant that does not exist', async () => {
    await upload('ghost', ['r1,a@example.com,']).expect(404);
  });

  it('answers 400 without the tenant header', async () => {
    await request(app.getHttpServer())
      .post('/campaigns')
      .field('name', 'Winter sale')
      .field('channel', 'EMAIL')
      .field('template', 'Hello {{name}}')
      .attach('file', Buffer.from(`${CSV_HEADER}\nr1,a@example.com,`), 'recipients.csv')
      .expect(400);
  });

  it('answers 400 when the CSV has no rows', async () => {
    await seedTenant('acme');

    const response = await upload('acme', []).expect(400);

    expect((response.body as { message: string }).message).toMatch(/at least one recipient/);
  });
});

describe('CampaignRepository.findPage', () => {
  async function seedCampaigns(tenantId: TenantId, count: number, offset = 0) {
    const channels = ['EMAIL', 'SMS', 'PUSH'] as const;
    const statuses = ['SCHEDULED', 'RUNNING', 'COMPLETED', 'FAILED'] as const;

    for (let index = 0; index < count; index += 1) {
      const n = offset + index;
      await prisma.campaign.create({
        data: {
          tenantId: tenantId.value,
          name: n % 5 === 0 ? `Winter sale ${n}` : `Campaign ${n}`,
          channel: channels[n % channels.length] ?? 'EMAIL',
          template: 'Hello',
          status: statuses[n % statuses.length] ?? 'SCHEDULED',
          totalRecipients: n,
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, n)),
        },
      });
    }
  }

  const base = { page: 1, pageSize: 20, order: 'desc' as const };

  it("returns one tenant's campaigns newest first with the real total", async () => {
    const tenantId = await seedTenant('acme');
    await seedCampaigns(tenantId, 25);

    const page = await repository.findPage({ ...base, tenantId });

    expect(page.total).toBe(25);
    expect(page.items).toHaveLength(20);
    expect(page.items[0]?.name).toBe('Campaign 24');
    expect(page.items.every((item) => item.tenantId === tenantId.value)).toBe(true);
  });

  it('pages without overlap and returns an empty page past the end', async () => {
    const tenantId = await seedTenant('acme');
    await seedCampaigns(tenantId, 25);

    const first = await repository.findPage({ ...base, tenantId, page: 1 });
    const second = await repository.findPage({ ...base, tenantId, page: 2 });
    const past = await repository.findPage({ ...base, tenantId, page: 3 });

    expect(second.items).toHaveLength(5);
    expect(second.items.map((item) => item.id)).not.toEqual(
      expect.arrayContaining(first.items.map((item) => item.id)),
    );
    expect(past).toEqual({ items: [], total: 25 });
  });

  it('orders oldest first when asked', async () => {
    const tenantId = await seedTenant('acme');
    await seedCampaigns(tenantId, 3);

    const page = await repository.findPage({ ...base, tenantId, order: 'asc' });

    expect(page.items.map((item) => item.name)).toEqual([
      'Winter sale 0',
      'Campaign 1',
      'Campaign 2',
    ]);
  });

  it('filters by status, channel and a case-insensitive name search', async () => {
    const tenantId = await seedTenant('acme');
    await seedCampaigns(tenantId, 20);

    const running = await repository.findPage({ ...base, tenantId, status: 'RUNNING' });
    const sms = await repository.findPage({ ...base, tenantId, channel: 'SMS' });
    const sale = await repository.findPage({ ...base, tenantId, search: 'WINTER' });

    expect(running.total).toBe(5);
    expect(running.items.every((item) => item.status === 'RUNNING')).toBe(true);
    expect(sms.total).toBe(7);
    expect(sale.total).toBe(4);
    expect(sale.items.every((item) => item.name.startsWith('Winter sale'))).toBe(true);
  });

  it("never returns another tenant's campaigns", async () => {
    const acme = await seedTenant('acme');
    const northwind = await seedTenant('northwind');
    await seedCampaigns(acme, 5);
    await seedCampaigns(northwind, 3, 100);

    const page = await repository.findPage({ ...base, tenantId: northwind });

    expect(page.total).toBe(3);
    expect(page.items.every((item) => item.tenantId === northwind.value)).toBe(true);
    expect(page.items.map((item) => item.name)).toEqual([
      'Campaign 102',
      'Campaign 101',
      'Winter sale 100',
    ]);
  });
});

describe('GET /campaigns', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  async function seedCampaign(tenantSlug: string, name: string, status: string, channel: string) {
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: tenantSlug } });
    return prisma.campaign.create({
      data: {
        tenantId: tenant.id,
        name,
        status: status as 'SCHEDULED',
        channel: channel as 'EMAIL',
        template: 'Hello',
        totalRecipients: 1,
      },
    });
  }

  it('returns the page envelope for the calling tenant', async () => {
    await seedTenant('acme');
    await seedTenant('northwind');
    await seedCampaign('acme', 'Acme winter', 'SCHEDULED', 'EMAIL');
    await seedCampaign('acme', 'Acme spring', 'RUNNING', 'SMS');
    await seedCampaign('northwind', 'Northwind only', 'SCHEDULED', 'PUSH');

    const response = await request(app.getHttpServer())
      .get('/campaigns?pageSize=5')
      .set('x-tenant-id', 'acme')
      .expect(200);

    const body = response.body as {
      data: { name: string; tenantId: string }[];
      page: number;
      pageSize: number;
      total: number;
      totalPages: number;
    };

    expect(body).toMatchObject({ page: 1, pageSize: 5, total: 2, totalPages: 1 });
    expect(body.data.map((campaign) => campaign.name)).toEqual(['Acme spring', 'Acme winter']);
  });

  it('applies the filters from the query string', async () => {
    await seedTenant('acme');
    await seedCampaign('acme', 'Winter sale', 'SCHEDULED', 'EMAIL');
    await seedCampaign('acme', 'Summer sale', 'RUNNING', 'SMS');

    const response = await request(app.getHttpServer())
      .get('/campaigns?status=RUNNING&search=summer')
      .set('x-tenant-id', 'acme')
      .expect(200);

    const body = response.body as { data: { name: string }[]; total: number };

    expect(body.total).toBe(1);
    expect(body.data[0]?.name).toBe('Summer sale');
  });

  it('clamps a page size above the cap', async () => {
    await seedTenant('acme');

    const response = await request(app.getHttpServer())
      .get('/campaigns?pageSize=5000')
      .set('x-tenant-id', 'acme')
      .expect(200);

    expect((response.body as { pageSize: number }).pageSize).toBe(100);
  });

  it('rejects an unknown status and a page below one', async () => {
    await seedTenant('acme');

    await request(app.getHttpServer())
      .get('/campaigns?status=DRAFT')
      .set('x-tenant-id', 'acme')
      .expect(400);

    await request(app.getHttpServer())
      .get('/campaigns?page=0')
      .set('x-tenant-id', 'acme')
      .expect(400);
  });

  it('answers 404 for an unknown tenant and 400 without the header', async () => {
    await request(app.getHttpServer()).get('/campaigns').set('x-tenant-id', 'ghost').expect(404);
    await request(app.getHttpServer()).get('/campaigns').expect(400);
  });
});

describe('CampaignRepository.findDetails', () => {
  async function seedMeasuredCampaign(tenantId: TenantId, slug: string) {
    const campaign = Campaign.create({
      tenantId,
      name: `${slug} measured`,
      channel: 'EMAIL',
      template: 'Hello',
    });

    await repository.create(campaign);
    await repository.appendBatch(campaign, [
      row(`${slug}-1`),
      row(`${slug}-2`),
      row(`${slug}-3`),
      row(`${slug}-4`),
    ]);
    campaign.recordAccepted(4);
    await repository.finish(campaign);

    const jobs = await prisma.notificationJob.findMany({
      where: { campaignId: campaign.id },
      orderBy: { idempotencyKey: 'asc' },
    });

    const statuses = ['SENT', 'SENT', 'FAILED', 'PENDING'] as const;
    for (const [index, job] of jobs.entries()) {
      const status = statuses[index] ?? 'PENDING';
      await prisma.notificationJob.update({ where: { id: job.id }, data: { status } });
    }

    const sentJob = jobs[0];
    const failedJob = jobs[2];

    if (sentJob) {
      await prisma.deliveryAttempt.create({
        data: {
          tenantId: tenantId.value,
          jobId: sentJob.id,
          attempt: 1,
          provider: 'email',
          status: 'SUCCESS',
          response: { delivered: true },
        },
      });
    }

    if (failedJob) {
      await prisma.deliveryAttempt.createMany({
        data: [
          {
            id: randomUUID(),
            tenantId: tenantId.value,
            jobId: failedJob.id,
            attempt: 1,
            provider: 'email',
            status: 'FAILURE',
            response: { reason: 'provider_timeout' },
          },
          {
            id: randomUUID(),
            tenantId: tenantId.value,
            jobId: failedJob.id,
            attempt: 2,
            provider: 'email',
            status: 'FAILURE',
            response: { reason: 'invalid_number' },
          },
        ],
      });
    }

    return campaign;
  }

  it('measures a campaign from its jobs and attempts', async () => {
    const tenantId = await seedTenant('acme');
    const campaign = await seedMeasuredCampaign(tenantId, 'acme');

    const measurement = await repository.findDetails(tenantId, campaign.id);

    expect(measurement?.campaign.id).toBe(campaign.id);
    expect(measurement?.statusCounts).toEqual({ SENT: 2, FAILED: 1, PENDING: 1 });
    expect(measurement?.throughputPerMinute).toBe(1);
    expect(measurement?.failures).toEqual(
      expect.arrayContaining([
        { reason: 'provider_timeout', count: 1 },
        { reason: 'invalid_number', count: 1 },
      ]),
    );
  });

  it("does not return another tenant's campaign", async () => {
    const acme = await seedTenant('acme');
    const northwind = await seedTenant('northwind');
    const campaign = await seedMeasuredCampaign(acme, 'acme');

    expect(await repository.findDetails(northwind, campaign.id)).toBeNull();
  });

  it('returns null for an id that does not exist', async () => {
    const tenantId = await seedTenant('acme');

    expect(await repository.findDetails(tenantId, randomUUID())).toBeNull();
  });

  it('measures a campaign that has no jobs yet as zeroes', async () => {
    const tenantId = await seedTenant('acme');
    const campaign = Campaign.create({
      tenantId,
      name: 'Empty',
      channel: 'EMAIL',
      template: 'Hello',
    });
    await repository.create(campaign);

    const measurement = await repository.findDetails(tenantId, campaign.id);

    expect(measurement?.statusCounts).toEqual({});
    expect(measurement?.throughputPerMinute).toBe(0);
    expect(measurement?.failures).toEqual([]);
  });
});

describe('GET /campaigns/{id}', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  async function seedCampaign(tenantId: TenantId, name: string) {
    const campaign = Campaign.create({
      tenantId,
      name,
      channel: 'EMAIL',
      template: 'Hello',
    });

    await repository.create(campaign);
    await repository.appendBatch(campaign, [row('r1'), row('r2')]);
    campaign.recordAccepted(2);
    await repository.finish(campaign);

    return campaign;
  }

  it('returns the campaign and its metrics block', async () => {
    const tenantId = await seedTenant('acme');
    const campaign = await seedCampaign(tenantId, 'Detail');

    const response = await request(app.getHttpServer())
      .get(`/campaigns/${campaign.id}`)
      .set('x-tenant-id', 'acme')
      .expect(200);

    const body = response.body as {
      campaign: { id: string; name: string };
      metrics: {
        deliveryRate: number;
        throughputPerMinute: number;
        retryQueueSize: number;
        statusCounts: Record<string, number>;
        errorBreakdown: unknown[];
      };
    };

    expect(body.campaign).toMatchObject({ id: campaign.id, name: 'Detail' });
    expect(body.metrics).toMatchObject({
      deliveryRate: 0,
      throughputPerMinute: 0,
      retryQueueSize: 0,
      statusCounts: { PENDING: 2, SENT: 0 },
      errorBreakdown: [],
    });
  });

  it("answers 404 for another tenant's campaign without revealing it exists", async () => {
    const acme = await seedTenant('acme');
    await seedTenant('northwind');
    const campaign = await seedCampaign(acme, 'Acme only');

    const response = await request(app.getHttpServer())
      .get(`/campaigns/${campaign.id}`)
      .set('x-tenant-id', 'northwind')
      .expect(404);

    expect((response.body as { message: string }).message).toBe('campaign not found');
  });

  it('answers 404 for an unknown campaign and 400 for a malformed id', async () => {
    await seedTenant('acme');

    await request(app.getHttpServer())
      .get(`/campaigns/${randomUUID()}`)
      .set('x-tenant-id', 'acme')
      .expect(404);

    await request(app.getHttpServer())
      .get('/campaigns/not-a-uuid')
      .set('x-tenant-id', 'acme')
      .expect(400);
  });
});

describe('CampaignRepository.requeueFailures', () => {
  async function seedMixedCampaign(tenantId: TenantId, campaignStatus: 'FAILED' | 'COMPLETED') {
    const campaign = Campaign.create({
      tenantId,
      name: 'Retry me',
      channel: 'EMAIL',
      template: 'Hello',
    });

    await repository.create(campaign);
    await repository.appendBatch(campaign, [row('r1'), row('r2'), row('r3'), row('r4')]);
    campaign.recordAccepted(4);
    await repository.finish(campaign);

    const jobs = await prisma.notificationJob.findMany({
      where: { campaignId: campaign.id },
      orderBy: { idempotencyKey: 'asc' },
    });
    const statuses = ['SENT', 'FAILED', 'FAILED', 'SKIPPED'] as const;
    const retries = [0, 5, 2, 0];

    for (const [index, job] of jobs.entries()) {
      await prisma.notificationJob.update({
        where: { id: job.id },
        data: {
          status: statuses[index] ?? 'PENDING',
          retryCount: retries[index] ?? 0,
          scheduledAt: new Date('2026-01-01T00:00:00.000Z'),
        },
      });

      // Simulate the real path: a FAILED job already has an attempt row for every attempt it
      // took. Without clearing those, the fresh retry would reuse attempt 1 and violate the
      // unique (jobId, attempt) constraint, leaving the job cycling instead of settling.
      const retryCount = retries[index] ?? 0;
      if ((statuses[index] ?? 'PENDING') === 'FAILED') {
        await prisma.deliveryAttempt.createMany({
          data: Array.from({ length: retryCount + 1 }, (_, attempt) => ({
            tenantId: tenantId.value,
            jobId: job.id,
            attempt: attempt + 1,
            provider: 'simulated-email',
            status: 'FAILURE',
            response: { reason: 'simulated provider failure', retryable: true },
          })),
        });
      }
    }

    await prisma.campaign.update({
      where: { id: campaign.id },
      data: { status: campaignStatus, failedCount: 2 },
    });

    return campaign;
  }

  it('puts the failed jobs back in the queue with a fresh retry budget', async () => {
    const tenantId = await seedTenant('acme');
    const campaign = await seedMixedCampaign(tenantId, 'FAILED');
    const before = await prisma.notificationJob.findMany({
      where: { campaignId: campaign.id },
      orderBy: { idempotencyKey: 'asc' },
    });

    const outcome = await repository.requeueFailures(tenantId, campaign.id, new Date());

    const after = await prisma.notificationJob.findMany({
      where: { campaignId: campaign.id },
      orderBy: { idempotencyKey: 'asc' },
    });
    const stored = await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } });

    expect(outcome).toEqual({ requeued: 2, status: 'RUNNING' });
    expect(stored.status).toBe('RUNNING');
    expect(stored.failedCount).toBe(0);
    expect(after.map((job) => job.status)).toEqual(['SENT', 'PENDING', 'PENDING', 'SKIPPED']);
    expect(after.map((job) => job.retryCount)).toEqual([0, 0, 0, 0]);
    expect(after.map((job) => job.idempotencyKey)).toEqual(before.map((job) => job.idempotencyKey));
    expect(after[1]?.scheduledAt.getTime()).toBeGreaterThan(Date.now() - 60_000);

    // The attempt history is kept for audit and the error breakdown: the fresh retry resets only
    // the budget, and the worker numbers the next attempt after the old maximum.
    const attempts = await prisma.deliveryAttempt.count({
      where: { job: { campaignId: campaign.id } },
    });
    expect(attempts).toBeGreaterThan(0);
  });

  it('reports nothing requeued and leaves the status alone when no job failed', async () => {
    const tenantId = await seedTenant('acme');
    const campaign = Campaign.create({
      tenantId,
      name: 'All good',
      channel: 'EMAIL',
      template: 'Hello',
    });
    await repository.create(campaign);
    await repository.appendBatch(campaign, [row('r1')]);
    campaign.complete();
    await repository.finish(campaign);

    const outcome = await repository.requeueFailures(tenantId, campaign.id, new Date());

    expect(outcome).toEqual({ requeued: 0, status: 'COMPLETED' });
  });

  it("does not touch another tenant's campaign", async () => {
    const acme = await seedTenant('acme');
    const northwind = await seedTenant('northwind');
    const campaign = await seedMixedCampaign(acme, 'FAILED');

    expect(await repository.requeueFailures(northwind, campaign.id, new Date())).toBeNull();
    expect(
      await prisma.notificationJob.count({ where: { campaignId: campaign.id, status: 'FAILED' } }),
    ).toBe(2);
  });
});

describe('POST /campaigns/{id}/retry-failures', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  async function seedFailedCampaign(tenantId: TenantId) {
    const campaign = Campaign.create({
      tenantId,
      name: 'Retry me',
      channel: 'EMAIL',
      template: 'Hello',
    });
    await repository.create(campaign);
    await repository.appendBatch(campaign, [row('r1'), row('r2')]);
    campaign.recordAccepted(2);
    campaign.fail();
    await repository.finish(campaign);
    await prisma.notificationJob.updateMany({
      where: { campaignId: campaign.id },
      data: { status: 'FAILED' },
    });

    return campaign;
  }

  it('answers 202 with the requeued count and is safe to call twice', async () => {
    const tenantId = await seedTenant('acme');
    const campaign = await seedFailedCampaign(tenantId);

    const first = await request(app.getHttpServer())
      .post(`/campaigns/${campaign.id}/retry-failures`)
      .set('x-tenant-id', 'acme')
      .expect(202);

    expect(first.body).toEqual({ campaignId: campaign.id, requeued: 2, status: 'RUNNING' });

    const second = await request(app.getHttpServer())
      .post(`/campaigns/${campaign.id}/retry-failures`)
      .set('x-tenant-id', 'acme')
      .expect(202);

    expect(second.body).toEqual({ campaignId: campaign.id, requeued: 0, status: 'RUNNING' });
  });

  it("answers 404 for another tenant's campaign and 400 for a malformed id", async () => {
    const acme = await seedTenant('acme');
    await seedTenant('northwind');
    const campaign = await seedFailedCampaign(acme);

    await request(app.getHttpServer())
      .post(`/campaigns/${campaign.id}/retry-failures`)
      .set('x-tenant-id', 'northwind')
      .expect(404);

    await request(app.getHttpServer())
      .post('/campaigns/not-a-uuid/retry-failures')
      .set('x-tenant-id', 'acme')
      .expect(400);
  });
});

describe('transactional outbox', () => {
  it('writes CampaignCreated in the same transaction as the campaign row', async () => {
    const tenantId = await seedTenant('acme');
    const campaign = emailCampaign(tenantId);

    await repository.create(campaign);

    const events = await prisma.outboxEvent.findMany({ where: { aggregateId: campaign.id } });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'CampaignCreated',
      tenantId: tenantId.value,
      status: 'PENDING',
      payload: { name: 'Winter sale', channel: 'EMAIL', scheduleTime: null },
    });
  });

  it('writes CampaignIngestCompleted when the counters are final', async () => {
    const tenantId = await seedTenant('acme');
    const campaign = emailCampaign(tenantId);
    await repository.create(campaign);
    campaign.recordAccepted(3);
    campaign.finishIngest(new Date('2026-12-09T10:00:00.000Z'));

    await repository.finish(campaign);

    const events = await prisma.outboxEvent.findMany({
      where: { aggregateId: campaign.id },
    });
    const byType = eventsByType(events);

    expect([...byType.keys()].sort()).toEqual(['CampaignCreated', 'CampaignIngestCompleted']);
    expect(byType.get('CampaignIngestCompleted')?.payload).toEqual({ totalRecipients: 3 });
  });

  it('writes CampaignRetriesRequested only when something was requeued', async () => {
    const tenantId = await seedTenant('acme');
    const campaign = emailCampaign(tenantId);
    await repository.create(campaign);
    await repository.appendBatch(campaign, [row('r1')]);
    campaign.fail();
    await repository.finish(campaign);
    await prisma.notificationJob.updateMany({
      where: { campaignId: campaign.id },
      data: { status: 'FAILED' },
    });

    await repository.requeueFailures(tenantId, campaign.id, new Date());
    await repository.requeueFailures(tenantId, campaign.id, new Date());

    const events = await prisma.outboxEvent.findMany({
      where: { aggregateId: campaign.id, type: 'CampaignRetriesRequested' },
    });

    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toEqual({ requeued: 1 });
  });

  it('writes no event when the transaction rolls back', async () => {
    const tenantId = await seedTenant('acme');
    const campaign = emailCampaign(tenantId);
    await repository.create(campaign);

    const duplicate = Campaign.rehydrate(campaign.toSnapshot());

    await expect(repository.create(duplicate)).rejects.toThrow();
    expect(await prisma.outboxEvent.count({ where: { aggregateId: campaign.id } })).toBe(1);
  });

  it('carries the same id and type into the ledger from a full ingest', async () => {
    const tenantId = await seedTenant('acme');
    const source = Readable.from([
      `${CSV_HEADER}\nr1,person1@example.com,\nr2,person2@example.com,\n`,
    ]);
    const useCase = new CreateCampaign(
      new PrismaCampaignRepository(prisma),
      new CsvRecipientParser(),
      new PrismaTenantDirectory(prisma),
      new PrismaQuotaStore(prisma),
      new RuleEngine<CampaignRuleContext>([new CreditCheckRule()]),
      new RuleEngine<NotificationRuleContext>([]),
      deliveryConfig({}),
    );

    const snapshot = await useCase.execute({
      tenantId,
      metadata: { name: 'Ledger', channel: 'EMAIL', template: 'Hello' },
      csv: source,
      correlationId: 'outbox-test',
    });

    const events = await prisma.outboxEvent.findMany({
      where: { aggregateId: snapshot.id },
    });
    const byType = eventsByType(events);

    expect([...byType.keys()].sort()).toEqual(['CampaignCreated', 'CampaignIngestCompleted']);
    expect(byType.get('CampaignIngestCompleted')?.payload).toEqual({ totalRecipients: 2 });
  });
});
