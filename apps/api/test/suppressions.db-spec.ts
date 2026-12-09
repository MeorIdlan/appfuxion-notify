import { Readable } from 'node:stream';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { CreateCampaign } from '../src/campaigns/application/create-campaign.js';
import { deliveryConfig } from '../src/delivery/delivery.config.js';
import { CsvRecipientParser } from '../src/campaigns/infrastructure/csv-recipient-parser.js';
import { PrismaCampaignRepository } from '../src/campaigns/infrastructure/prisma-campaign.repository.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { PrismaDeliveryStore } from '../src/delivery/infrastructure/prisma-delivery.store.js';
import type { CampaignRuleContext, NotificationRuleContext } from '../src/rules/domain/contexts.js';
import { RuleEngine } from '../src/rules/domain/rule.js';
import { CreditCheckRule } from '../src/rules/domain/credit-check.rule.js';
import { SuppressionRule } from '../src/rules/domain/suppression.rule.js';
import type { SuppressionEntry } from '../src/rules/application/suppression.store.js';
import { PrismaQuotaStore } from '../src/rules/infrastructure/prisma-quota.store.js';
import { PrismaSuppressionStore } from '../src/rules/infrastructure/prisma-suppression.store.js';
import { TenantId } from '../src/shared/domain/tenant-id.js';
import { PrismaTenantDirectory } from '../src/shared/infrastructure/prisma-tenant.directory.js';

const prisma = new PrismaService();
const suppressions = new PrismaSuppressionStore(prisma);

async function truncate(): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE suppressions, outbox_events, delivery_attempts, notification_jobs, recipients, campaigns, tenants CASCADE',
  );
}

async function seedTenant(slug: string) {
  const tenant = await prisma.tenant.create({
    data: { slug, name: `${slug} Inc`, timezone: 'Asia/Kuala_Lumpur' },
  });

  return TenantId.create(tenant.id);
}

function ingest() {
  return new CreateCampaign(
    new PrismaCampaignRepository(prisma),
    new CsvRecipientParser(),
    new PrismaTenantDirectory(prisma),
    new PrismaQuotaStore(prisma),
    new RuleEngine<CampaignRuleContext>([new CreditCheckRule()]),
    new RuleEngine<NotificationRuleContext>([new SuppressionRule(suppressions)]),
    deliveryConfig({}),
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

describe('PrismaSuppressionStore', () => {
  it('keeps one row per tenant, channel and address, and updates the reason', async () => {
    const tenantId = await seedTenant('acme');

    const first = await suppressions.add(tenantId.value, {
      channel: 'EMAIL',
      address: 'person@example.com',
      reason: 'unsubscribed',
    });
    const second = await suppressions.add(tenantId.value, {
      channel: 'EMAIL',
      address: 'person@example.com',
      reason: 'bounced',
    });

    expect(second.id).toBe(first.id);
    expect(second.reason).toBe('bounced');
    expect(await suppressions.list(tenantId.value)).toHaveLength(1);
  });

  it('never answers another tenant’s list', async () => {
    const acme = await seedTenant('acme');
    const northwind = await seedTenant('northwind');

    await suppressions.add(acme.value, {
      channel: 'EMAIL',
      address: 'person@example.com',
      reason: null,
    });

    expect(await suppressions.list(northwind.value)).toEqual([]);
    expect(
      await suppressions.suppressedAddresses(northwind.value, 'EMAIL', ['person@example.com']),
    ).toEqual(new Set());
  });

  it('filters the list by channel', async () => {
    const tenantId = await seedTenant('acme');

    await suppressions.add(tenantId.value, {
      channel: 'EMAIL',
      address: 'person@example.com',
      reason: null,
    });
    await suppressions.add(tenantId.value, {
      channel: 'SMS',
      address: '+60123456789',
      reason: null,
    });

    expect(await suppressions.list(tenantId.value, 'SMS')).toEqual([
      expect.objectContaining({ channel: 'SMS', address: '+60123456789' }),
    ]);
  });

  it('removes only its own tenant’s entry', async () => {
    const acme = await seedTenant('acme');
    const northwind = await seedTenant('northwind');
    const entry = await suppressions.add(acme.value, {
      channel: 'EMAIL',
      address: 'person@example.com',
      reason: null,
    });

    expect(await suppressions.remove(northwind.value, entry.id)).toBe(false);
    expect(await suppressions.list(acme.value)).toHaveLength(1);
    expect(await suppressions.remove(acme.value, entry.id)).toBe(true);
    expect(await suppressions.list(acme.value)).toEqual([]);
  });
});

describe('suppression at ingest (FR-25)', () => {
  it('writes a suppressed recipient as SKIPPED and never leases it', async () => {
    const tenantId = await seedTenant('acme');

    await suppressions.add(tenantId.value, {
      channel: 'EMAIL',
      address: 'opted-out@example.com',
      reason: 'unsubscribed',
    });

    const snapshot = await ingest().execute({
      tenantId,
      metadata: { name: 'Winter sale', channel: 'EMAIL', template: 'Hello {{recipientId}}' },
      csv: Readable.from([
        'recipientId,email,phone\nr1,opted-out@example.com,\nr2,stays@example.com,',
      ]),
      correlationId: 'corr-1',
    });

    const jobs = await prisma.notificationJob.findMany({
      where: { campaignId: snapshot.id },
      include: { recipient: true },
    });
    const skipped = jobs.find((job) => job.recipient.recipientId === 'r1');
    const pending = jobs.find((job) => job.recipient.recipientId === 'r2');

    expect(skipped?.status).toBe('SKIPPED');
    expect(pending?.status).toBe('PENDING');

    const event = await prisma.outboxEvent.findFirstOrThrow({
      where: { aggregateId: skipped?.id, type: 'NotificationSkipped' },
    });
    expect(event.payload).toMatchObject({
      reason: 'recipient is on the suppression list',
      rule: 'suppression',
    });

    // The feeder leases PENDING/DELAYED only, so a skipped job can never reach a worker.
    const store = new PrismaDeliveryStore(prisma, deliveryConfig({}));
    const leased = await store.leaseDueJobs(10, new Date());

    expect(leased.map((job) => job.jobId)).toEqual([pending?.id]);
  });
});

describe('suppressions API', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('adds, lists and removes an entry for the request tenant', async () => {
    await seedTenant('acme');

    const created = await request(app.getHttpServer())
      .post('/suppressions')
      .set('x-tenant-id', 'acme')
      .send({ channel: 'EMAIL', address: 'Person@Example.com', reason: 'unsubscribed' })
      .expect(201);

    const entry = created.body as SuppressionEntry;

    expect(entry).toMatchObject({
      channel: 'EMAIL',
      address: 'person@example.com',
      reason: 'unsubscribed',
    });

    const listed = await request(app.getHttpServer())
      .get('/suppressions')
      .set('x-tenant-id', 'acme')
      .expect(200);

    expect(listed.body).toHaveLength(1);

    await request(app.getHttpServer())
      .delete(`/suppressions/${entry.id}`)
      .set('x-tenant-id', 'acme')
      .expect(204);

    const empty = await request(app.getHttpServer())
      .get('/suppressions')
      .set('x-tenant-id', 'acme')
      .expect(200);

    expect(empty.body).toEqual([]);
  });

  it('answers 400 for a channel or address the platform cannot send to', async () => {
    await seedTenant('acme');

    await request(app.getHttpServer())
      .post('/suppressions')
      .set('x-tenant-id', 'acme')
      .send({ channel: 'FAX', address: 'x' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/suppressions')
      .set('x-tenant-id', 'acme')
      .send({ channel: 'EMAIL', address: 'not-an-email' })
      .expect(400);
  });

  it('answers 404 when the entry belongs to another tenant', async () => {
    const acme = await seedTenant('acme');
    await seedTenant('northwind');
    const entry = await suppressions.add(acme.value, {
      channel: 'EMAIL',
      address: 'person@example.com',
      reason: null,
    });

    await request(app.getHttpServer())
      .delete(`/suppressions/${entry.id}`)
      .set('x-tenant-id', 'northwind')
      .expect(404);
  });
});
