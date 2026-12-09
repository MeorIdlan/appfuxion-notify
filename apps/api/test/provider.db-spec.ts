import { randomUUID } from 'node:crypto';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { PROVIDER_CONFIG, type ProviderConfig } from '../src/provider/provider.config.js';

const prisma = new PrismaService();

const providerSettings: ProviderConfig = {
  latencyMinMs: 0,
  latencyMaxMs: 0,
  failureRate: 0,
  rateLimitPerMinute: 2,
};

let app: INestApplication<App>;

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tenantId: randomUUID(),
    campaignId: randomUUID(),
    jobId: randomUUID(),
    attempt: 1,
    recipient: {
      recipientId: 'r-42',
      email: 'someone@example.com',
      phone: '+60123456789',
    },
    subject: 'Winter sale',
    body: 'Hello r-42',
    ...overrides,
  };
}

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PROVIDER_CONFIG)
    .useValue(providerSettings)
    .compile();

  app = moduleRef.createNestApplication();
  await app.init();
});

beforeEach(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE TABLE provider_messages');
});

afterAll(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE TABLE provider_messages');
  await app.close();
  await prisma.$disconnect();
});

describe('POST /provider/:channel/send', () => {
  it('accepts a message, answers 202 and records the output in the database', async () => {
    const body = payload();
    const jobId = body.jobId as string;

    const response = await request(app.getHttpServer())
      .post('/provider/email/send')
      .set('idempotency-key', 'key-1')
      .send(body)
      .expect(202);

    expect(response.body).toMatchObject({ provider: 'simulated-email', status: 'ACCEPTED' });
    const accepted = response.body as { messageId: string };
    expect(accepted.messageId).toMatch(/^[0-9a-f-]{36}$/);

    const stored = await prisma.providerMessage.findFirstOrThrow({ where: { jobId } });
    expect(stored).toMatchObject({
      id: accepted.messageId,
      tenantId: body.tenantId,
      campaignId: body.campaignId,
      channel: 'EMAIL',
      recipient: 'someone@example.com',
      recipientMasked: 's***@example.com',
      subject: 'Winter sale',
      body: 'Hello r-42',
      status: 'ACCEPTED',
      idempotencyKey: 'key-1',
    });
  });

  it('refuses an email with no address, and writes nothing', async () => {
    await request(app.getHttpServer())
      .post('/provider/email/send')
      .send(payload({ recipient: { recipientId: 'r-1', email: null, phone: null } }))
      .expect(422);

    await expect(prisma.providerMessage.count()).resolves.toBe(0);
  });

  it('rejects a body that is not a provider request', async () => {
    await request(app.getHttpServer())
      .post('/provider/email/send')
      .send({ tenantId: 'not-a-uuid' })
      .expect(400);
  });

  it('rejects an unknown channel', async () => {
    await request(app.getHttpServer()).post('/provider/fax/send').send(payload()).expect(400);
  });

  it('accepts a push addressed by recipient id', async () => {
    const body = payload();

    await request(app.getHttpServer()).post('/provider/push/send').send(body).expect(202);

    const stored = await prisma.providerMessage.findFirstOrThrow({
      where: { jobId: body.jobId as string },
    });
    expect(stored).toMatchObject({ channel: 'PUSH', recipient: 'r-42', recipientMasked: 'r***' });
  });

  it('answers 429 with Retry-After once the channel quota is spent', async () => {
    const url = '/provider/sms/send';

    await request(app.getHttpServer()).post(url).send(payload()).expect(202);
    await request(app.getHttpServer()).post(url).send(payload()).expect(202);

    const refused = await request(app.getHttpServer()).post(url).send(payload()).expect(429);

    expect(refused.headers['retry-after']).toBeDefined();
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('does not send twice for the same idempotency key', async () => {
    const body = payload();
    const url = '/provider/push/send';

    const first = await request(app.getHttpServer())
      .post(url)
      .set('idempotency-key', 'key-duplicate')
      .send(body)
      .expect(202);
    const second = await request(app.getHttpServer())
      .post(url)
      .set('idempotency-key', 'key-duplicate')
      .send(body)
      .expect(202);

    const original = first.body as { messageId: string };
    const repeated = second.body as { messageId: string; duplicate: boolean };

    expect(repeated).toMatchObject({ messageId: original.messageId, duplicate: true });
    await expect(
      prisma.providerMessage.count({ where: { idempotencyKey: 'key-duplicate' } }),
    ).resolves.toBe(1);
  });
});
