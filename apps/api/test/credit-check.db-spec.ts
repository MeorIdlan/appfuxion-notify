import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { PrismaSuppressionStore } from '../src/rules/infrastructure/prisma-suppression.store.js';

const prisma = new PrismaService();
const suppressions = new PrismaSuppressionStore(prisma);
const CSV_HEADER = 'recipientId,email,phone';

async function truncate(): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE suppressions, outbox_events, delivery_attempts, notification_jobs, recipients, campaigns, tenants CASCADE',
  );
}

async function seedTenant(
  slug: string,
  quota: { monthlyMessageLimit?: number; remainingCredits?: number } = {},
) {
  return prisma.tenant.create({
    data: {
      slug,
      name: `${slug} Inc`,
      timezone: 'Asia/Kuala_Lumpur',
      monthlyMessageLimit: quota.monthlyMessageLimit ?? 0,
      remainingCredits: quota.remainingCredits ?? 0,
    },
  });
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

describe('credit check (FR-28)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  function upload(tenant: string, rows: string[]) {
    const http = request(app.getHttpServer()).post('/campaigns').set('x-tenant-id', tenant);

    http.field('name', 'Winter sale').field('channel', 'EMAIL').field('template', 'Hello');

    return http.attach('file', Buffer.from([CSV_HEADER, ...rows].join('\n')), 'recipients.csv');
  }

  it('refuses an upload that needs more messages than the tenant has left', async () => {
    await seedTenant('acme', { monthlyMessageLimit: 2 });

    const response = await upload('acme', [
      'r1,a@example.com,',
      'r2,b@example.com,',
      'r3,c@example.com,',
    ]).expect(402);

    expect(response.body).toMatchObject({
      statusCode: 402,
      error: 'Payment Required',
      message: 'the campaign needs 3 messages but only 2 remain',
    });
    expect(await prisma.campaign.count()).toBe(0);
    expect(await prisma.notificationJob.count()).toBe(0);
    expect(await prisma.recipient.count()).toBe(0);
  });

  it('accepts an upload that exactly fills the limit and counts it as usage', async () => {
    await seedTenant('acme', { monthlyMessageLimit: 2 });

    await upload('acme', ['r1,a@example.com,', 'r2,b@example.com,']).expect(202);

    expect(await prisma.notificationJob.count()).toBe(2);

    const second = await upload('acme', ['r3,c@example.com,']).expect(402);
    const refused = second.body as { message: string };

    expect(refused.message).toMatch(/no message quota left/);
  });

  it('refuses a tenant whose usage is already past the limit', async () => {
    const tenant = await seedTenant('acme', { monthlyMessageLimit: 1 });

    // One job created this month, so nothing remains — the upload is refused before the
    // campaign row exists, not halfway through the file.
    const campaign = await prisma.campaign.create({
      data: {
        tenantId: tenant.id,
        name: 'Earlier',
        channel: 'EMAIL',
        template: 'T',
        totalRecipients: 1,
      },
    });
    const recipient = await prisma.recipient.create({
      data: {
        tenantId: tenant.id,
        campaignId: campaign.id,
        recipientId: 'earlier-1',
        email: 'earlier@example.com',
      },
    });
    await prisma.notificationJob.create({
      data: {
        tenantId: tenant.id,
        campaignId: campaign.id,
        recipientId: recipient.id,
        channel: 'EMAIL',
        shard: 0,
        status: 'SENT',
        idempotencyKey: 'earlier-key',
      },
    });

    const response = await upload('acme', ['r1,a@example.com,']).expect(402);
    const refused = response.body as { message: string };

    expect(refused.message).toMatch(/no message quota left/);
    expect(await prisma.campaign.count()).toBe(1);
  });

  it('reserves the tenant credit balance for the messages it will send', async () => {
    const tenant = await seedTenant('acme', { remainingCredits: 10 });

    await upload('acme', ['r1,a@example.com,', 'r2,b@example.com,', 'r3,c@example.com,']).expect(
      202,
    );

    const stored = await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id } });

    expect(stored.remainingCredits).toBe(7);
  });

  it('does not bill messages a rule skipped', async () => {
    const tenant = await seedTenant('acme', { remainingCredits: 10 });

    await suppressions.add(tenant.id, {
      channel: 'EMAIL',
      address: 'opted-out@example.com',
      reason: 'unsubscribed',
    });

    await upload('acme', [
      'r1,opted-out@example.com,',
      'r2,b@example.com,',
      'r3,c@example.com,',
    ]).expect(202);

    const stored = await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id } });
    const skipped = await prisma.notificationJob.count({ where: { status: 'SKIPPED' } });

    expect(skipped).toBe(1);
    expect(stored.remainingCredits).toBe(8);
  });
});
