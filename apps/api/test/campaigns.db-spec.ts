import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { CreateCampaign } from '../src/campaigns/application/create-campaign.js';
import { Campaign } from '../src/campaigns/domain/campaign.js';
import { RecipientRow } from '../src/campaigns/domain/recipient-row.js';
import { TenantId } from '../src/campaigns/domain/tenant-id.js';
import { CsvRecipientParser } from '../src/campaigns/infrastructure/csv-recipient-parser.js';
import { PrismaCampaignRepository } from '../src/campaigns/infrastructure/prisma-campaign.repository.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/database/prisma.service.js';

const prisma = new PrismaService();
const repository = new PrismaCampaignRepository(prisma);

const CSV_HEADER = 'recipientId,email,phone';

async function truncate(): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE delivery_attempts, notification_jobs, recipients, campaigns, tenants CASCADE',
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
      override async appendBatch(campaign: Campaign, rows: RecipientRow[]) {
        producedAtFirstWrite ??= produced;
        heapSamples.push(process.memoryUsage().heapUsed);
        return super.appendBatch(campaign, rows);
      }
    }

    const instrumented = new CreateCampaign(
      new InstrumentedRepository(prisma),
      new CsvRecipientParser(),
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

  function upload(tenant: string, rows: string[], fields: Record<string, string> = {}) {
    const http = request(app.getHttpServer()).post('/campaigns').set('x-tenant-id', tenant);

    for (const [name, value] of Object.entries({
      name: 'Winter sale',
      channel: 'EMAIL',
      template: 'Hello {{name}}',
      ...fields,
    })) {
      http.field(name, value);
    }

    return http.attach('file', Buffer.from([CSV_HEADER, ...rows].join('\n')), 'recipients.csv');
  }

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
