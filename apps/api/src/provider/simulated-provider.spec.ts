import { describe, expect, it } from 'vitest';

import type { PrismaService } from '../database/prisma.service.js';
import type { ProviderConfig } from './provider.config.js';
import { ProviderRejection, SimulatedProvider } from './simulated-provider.js';
import type { ProviderSendRequest } from './provider-request.js';

class FakePrisma {
  readonly rows: Record<string, unknown>[] = [];

  readonly providerMessage = {
    create: ({ data }: { data: Record<string, unknown> }): Promise<Record<string, unknown>> => {
      this.rows.push(data);
      return Promise.resolve(data);
    },
    findFirst: ({
      where,
    }: {
      where: { tenantId: string; idempotencyKey: string | null; status: string };
    }): Promise<{ id: string } | null> => {
      const found = this.rows.find(
        (row) =>
          row.tenantId === where.tenantId &&
          row.idempotencyKey === where.idempotencyKey &&
          row.status === where.status,
      );

      return Promise.resolve(found === undefined ? null : { id: found.id as string });
    },
  };
}

function config(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    latencyMinMs: 0,
    latencyMaxMs: 0,
    failureRate: 0,
    rateLimitPerMinute: 100,
    ...overrides,
  };
}

function request(overrides: Partial<ProviderSendRequest> = {}): ProviderSendRequest {
  return {
    tenantId: '11111111-1111-4111-8111-111111111111',
    campaignId: '22222222-2222-4222-8222-222222222222',
    jobId: '33333333-3333-4333-8333-333333333333',
    attempt: 1,
    idempotencyKey: 'key-1',
    correlationId: 'corr-1',
    recipient: { recipientId: 'r-42', email: 'someone@example.com', phone: '+60123456789' },
    subject: 'Winter sale',
    body: 'Hello r-42',
    ...overrides,
  };
}

function build(settings: ProviderConfig = config()) {
  const prisma = new FakePrisma();
  const provider = new SimulatedProvider(prisma as unknown as PrismaService, settings);

  return { provider, prisma };
}

describe('SimulatedProvider', () => {
  it('accepts an email and records the output with the address masked', async () => {
    const { provider, prisma } = build();

    const acceptance = await provider.send('EMAIL', request());

    expect(acceptance).toMatchObject({ provider: 'simulated-email' });
    expect(acceptance.messageId).toMatch(/^[0-9a-f-]{36}$/);
    expect(prisma.rows).toHaveLength(1);
    expect(prisma.rows[0]).toMatchObject({
      id: acceptance.messageId,
      channel: 'EMAIL',
      status: 'ACCEPTED',
      recipient: 'someone@example.com',
      recipientMasked: 's***@example.com',
      subject: 'Winter sale',
      body: 'Hello r-42',
      idempotencyKey: 'key-1',
      error: null,
    });
  });

  it('fails at the configured rate and records the refusal', async () => {
    const { provider, prisma } = build(config({ failureRate: 1 }));

    await expect(provider.send('SMS', request())).rejects.toMatchObject({
      status: 503,
      message: 'simulated provider failure',
    });
    expect(prisma.rows[0]).toMatchObject({
      channel: 'SMS',
      status: 'REJECTED',
      error: 'simulated provider failure',
    });
  });

  it('refuses an email that has no address, and records nothing', async () => {
    const { provider, prisma } = build();

    await expect(
      provider.send(
        'EMAIL',
        request({ recipient: { recipientId: 'r-1', email: null, phone: null } }),
      ),
    ).rejects.toMatchObject({ status: 422 });

    expect(prisma.rows).toEqual([]);
  });

  it('refuses a phone number a provider could not dial', async () => {
    const { provider } = build();

    await expect(
      provider.send(
        'SMS',
        request({ recipient: { recipientId: 'r-1', email: null, phone: '12' } }),
      ),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('uses the recipient id as the push destination and masks it', async () => {
    const { provider, prisma } = build();

    await provider.send('PUSH', request());

    expect(prisma.rows[0]).toMatchObject({ recipient: 'r-42', recipientMasked: 'r***' });
  });

  it('enforces its own quota and answers 429 with Retry-After', async () => {
    const { provider, prisma } = build(config({ rateLimitPerMinute: 1 }));

    await provider.send('EMAIL', request());

    await expect(
      provider.send('EMAIL', request({ idempotencyKey: 'key-2' })),
    ).rejects.toMatchObject({
      status: 429,
      retryAfterSeconds: 60,
    });
    expect(prisma.rows).toHaveLength(1);
  });

  it('gives each channel its own quota', async () => {
    const { provider } = build(config({ rateLimitPerMinute: 1 }));

    await provider.send('EMAIL', request());
    await expect(
      provider.send('SMS', request({ idempotencyKey: 'key-sms' })),
    ).resolves.toMatchObject({
      provider: 'simulated-sms',
    });
  });

  it('throws a rejection type the controller can map to a status', async () => {
    const { provider } = build(config({ failureRate: 1 }));

    await expect(provider.send('PUSH', request())).rejects.toBeInstanceOf(ProviderRejection);
  });

  it('returns the original receipt when the same key is sent twice', async () => {
    const { provider, prisma } = build();

    const first = await provider.send('EMAIL', request());
    const second = await provider.send('EMAIL', request());

    expect(second).toMatchObject({ messageId: first.messageId, duplicate: true });
    expect(prisma.rows).toHaveLength(1);
  });

  it('does not let a rejected attempt burn the idempotency key', async () => {
    const prisma = new FakePrisma();
    const failing = new SimulatedProvider(
      prisma as unknown as PrismaService,
      config({ failureRate: 1 }),
    );
    const healthy = new SimulatedProvider(
      prisma as unknown as PrismaService,
      config({ failureRate: 0 }),
    );

    await expect(failing.send('EMAIL', request())).rejects.toMatchObject({ status: 503 });

    const accepted = await healthy.send('EMAIL', request());

    expect(accepted.duplicate).toBe(false);
    expect(prisma.rows.map((row) => row.status)).toEqual(['REJECTED', 'ACCEPTED']);
  });
});
