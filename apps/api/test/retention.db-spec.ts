import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { PrismaService } from '../src/database/prisma.service.js';

const prisma = new PrismaService();

async function truncate(): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE outbox_events, delivery_attempts, notification_jobs, recipients, campaigns, tenants CASCADE',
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

interface Seeded {
  tenantId: string;
  firstCampaignId: string;
}

/**
 * Enough rows that the planner has a choice: 10 campaigns of 100 recipients and a job each, so a
 * recipient lookup is 1% of the job table. With no index it is a sequential scan; with one it is an
 * index scan, which is the difference a cascaded campaign delete feels.
 */
async function seedCampaigns(): Promise<Seeded> {
  const tenant = await prisma.tenant.create({
    data: { slug: `retention-${randomUUID()}`, name: 'Retention test' },
  });
  let firstCampaignId = '';

  for (let campaign = 0; campaign < 10; campaign += 1) {
    const row = await prisma.campaign.create({
      data: {
        tenantId: tenant.id,
        name: `campaign-${campaign}`,
        channel: 'EMAIL',
        template: 'Hello',
        status: 'RUNNING',
      },
    });
    firstCampaignId ||= row.id;

    const recipients = Array.from({ length: 100 }, (_, index) => ({
      id: randomUUID(),
      tenantId: tenant.id,
      campaignId: row.id,
      recipientId: `r-${campaign}-${index}`,
      email: `r-${campaign}-${index}@example.com`,
      timezone: 'UTC',
    }));

    await prisma.recipient.createMany({ data: recipients });
    await prisma.notificationJob.createMany({
      data: recipients.map((recipient, index) => ({
        id: randomUUID(),
        tenantId: tenant.id,
        campaignId: row.id,
        recipientId: recipient.id,
        channel: 'EMAIL' as const,
        shard: 0,
        idempotencyKey: `key-${campaign}-${index}`,
      })),
    });
  }

  // The planner needs statistics to prefer the index; without them it guesses.
  await prisma.$executeRawUnsafe('ANALYZE notification_jobs');
  await prisma.$executeRawUnsafe('ANALYZE recipients');

  return { tenantId: tenant.id, firstCampaignId };
}

describe('retention indexes', () => {
  it('finds a recipient’s jobs through an index, not a scan of the job table', async () => {
    const seeded = await seedCampaigns();
    const recipient = await prisma.recipient.findFirstOrThrow({
      where: { campaignId: seeded.firstCampaignId },
      select: { id: true },
    });

    const plan = await prisma.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(
      `EXPLAIN DELETE FROM notification_jobs WHERE "recipientId" = $1::uuid`,
      recipient.id,
    );
    const text = plan.map((row) => row['QUERY PLAN']).join('\n');

    expect(text).toMatch(/Index Scan using "notification_jobs_recipientId_idx"/);
    expect(text).not.toMatch(/Seq Scan on notification_jobs/);
  });

  it('leads the recipients index with the campaign, so ingest and the cascade share it', async () => {
    const rows = await prisma.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'recipients'
    `;

    expect(rows.some((row) => /INDEX .* \("campaignId", "tenantId"\)/.test(row.indexdef))).toBe(
      true,
    );
    expect(rows.some((row) => /INDEX .* \("tenantId", "campaignId"\)/.test(row.indexdef))).toBe(
      false,
    );
  });
});
