import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/database/prisma.service.js';

const prisma = new PrismaService();

async function truncate(): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE delivery_attempts, notification_jobs, recipients, campaigns, tenants CASCADE',
  );
}

async function seedGraph(slug: string) {
  const tenant = await prisma.tenant.create({
    data: { slug, name: `${slug} Inc`, timezone: 'Asia/Kuala_Lumpur' },
  });
  const campaign = await prisma.campaign.create({
    data: {
      tenantId: tenant.id,
      name: 'Winter sale',
      channel: 'EMAIL',
      template: 'Hello {{name}}',
      totalRecipients: 1,
    },
  });
  const recipient = await prisma.recipient.create({
    data: {
      tenantId: tenant.id,
      campaignId: campaign.id,
      recipientId: `${slug}-recipient-1`,
      email: 'person@example.com',
    },
  });
  const job = await prisma.notificationJob.create({
    data: {
      tenantId: tenant.id,
      campaignId: campaign.id,
      recipientId: recipient.id,
      channel: 'EMAIL',
      shard: 0,
      idempotencyKey: `${slug}-job-1`,
    },
  });
  const attempt = await prisma.deliveryAttempt.create({
    data: {
      tenantId: tenant.id,
      jobId: job.id,
      attempt: 1,
      provider: 'email',
      status: 'SUCCESS',
      response: { delivered: true },
    },
  });

  return { tenant, campaign, recipient, job, attempt };
}

async function counts() {
  const [tenants, campaigns, recipients, jobs, attempts] = await Promise.all([
    prisma.tenant.count(),
    prisma.campaign.count(),
    prisma.recipient.count(),
    prisma.notificationJob.count(),
    prisma.deliveryAttempt.count(),
  ]);
  return { tenants, campaigns, recipients, jobs, attempts };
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

describe('schema', () => {
  it('round-trips a tenant-scoped campaign graph with enums', async () => {
    const { tenant, campaign, job, attempt } = await seedGraph('acme');

    expect(campaign.status).toBe('SCHEDULED');
    expect(job.status).toBe('PENDING');
    expect(attempt.status).toBe('SUCCESS');
    expect(job.tenantId).toBe(tenant.id);
    expect(campaign.channel).toBe('EMAIL');
  });

  it('rejects a duplicate idempotency key', async () => {
    const { tenant, campaign, recipient, job } = await seedGraph('acme');

    await expect(
      prisma.notificationJob.create({
        data: {
          tenantId: tenant.id,
          campaignId: campaign.id,
          recipientId: recipient.id,
          channel: 'SMS',
          shard: 0,
          idempotencyKey: job.idempotencyKey,
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('rejects a second attempt with the same attempt number for a job', async () => {
    const { tenant, job } = await seedGraph('acme');

    await expect(
      prisma.deliveryAttempt.create({
        data: {
          tenantId: tenant.id,
          jobId: job.id,
          attempt: 1,
          provider: 'email',
          status: 'FAILURE',
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('cascades a campaign delete to recipients, jobs and attempts', async () => {
    const { campaign } = await seedGraph('acme');

    await prisma.campaign.delete({ where: { id: campaign.id } });

    expect(await counts()).toEqual({
      tenants: 1,
      campaigns: 0,
      recipients: 0,
      jobs: 0,
      attempts: 0,
    });
  });

  it('cascades a tenant delete to everything it owns', async () => {
    const { tenant } = await seedGraph('acme');
    await seedGraph('northwind');

    await prisma.tenant.delete({ where: { id: tenant.id } });

    expect(await counts()).toEqual({
      tenants: 1,
      campaigns: 1,
      recipients: 1,
      jobs: 1,
      attempts: 1,
    });
  });

  it('indexes (tenant_id, status) on campaigns and jobs', async () => {
    const rows = await prisma.$queryRaw<{ tablename: string; indexdef: string }[]>`
      SELECT tablename, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename IN ('campaigns', 'notification_jobs')
    `;

    const hasIndex = (table: string) =>
      rows.some(
        (row) =>
          row.tablename === table &&
          row.indexdef.includes('tenantId') &&
          row.indexdef.includes('status'),
      );

    expect(hasIndex('campaigns')).toBe(true);
    expect(hasIndex('notification_jobs')).toBe(true);
  });
});

describe('readiness', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('reports ready with a 200 when Postgres answers', async () => {
    const response = await request(app.getHttpServer()).get('/health/ready').expect(200);

    expect(response.body).toEqual({ status: 'ready', database: 'up' });
  });

  it('keeps liveness independent of the database', async () => {
    await request(app.getHttpServer()).get('/health').expect(200);
  });
});
