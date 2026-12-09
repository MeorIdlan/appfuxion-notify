import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Channel } from '@appfuxion/shared';

import { PrismaService } from '../database/prisma.service.js';
import { logEvent } from '../observability/structured-log.js';
import { EmailAddress } from '../shared/domain/email-address.js';
import { DomainValidationError } from '../shared/domain/errors.js';
import { PhoneNumber } from '../shared/domain/phone-number.js';
import { PROVIDER_CONFIG, type ProviderConfig } from './provider.config.js';
import { FixedWindowRateLimiter } from './provider-rate-limiter.js';
import type { ProviderSendRequest } from './provider-request.js';

/** A refusal with the HTTP status the provider would answer with. */
export class ProviderRejection extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterSeconds = 0,
  ) {
    super(message);
    this.name = 'ProviderRejection';
  }
}

export interface ProviderAcceptance {
  messageId: string;
  provider: string;
  latencyMs: number;
  /** True when the key had already been accepted: the provider did not send again. */
  duplicate: boolean;
}

interface ProviderAddress {
  value: string;
  masked: string;
}

/**
 * The simulated provider (FR-11). It never touches SMTP, SMS or a push service: it waits
 * like a network call, fails at the configured rate, enforces its own quota, and writes
 * what it "sent" to `provider_messages`. That row is the notification output the
 * assessment asks to log to the database.
 */
@Injectable()
export class SimulatedProvider {
  /** Replaceable in tests so the failure decision is deterministic. */
  random: () => number = Math.random;

  private readonly logger = new Logger(SimulatedProvider.name);
  private readonly limiters = new Map<Channel, FixedWindowRateLimiter>();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(PROVIDER_CONFIG) private readonly config: ProviderConfig,
  ) {}

  async send(channel: Channel, request: ProviderSendRequest): Promise<ProviderAcceptance> {
    const address = addressFor(channel, request);

    // The provider's half of the no-duplicate guarantee (FR-15): the worker's key travels
    // with the request, so a redelivery after a crash returns the original receipt instead
    // of sending the message twice.
    const accepted = await this.acceptedFor(request);

    if (accepted !== null) {
      logEvent(this.logger, 'provider.message.duplicate', {
        tenantId: request.tenantId,
        campaignId: request.campaignId,
        notificationId: request.jobId,
        channel,
        correlationId: request.correlationId,
        status: 'ACCEPTED',
        recipient: address.masked,
        messageId: accepted.id,
      });

      return {
        messageId: accepted.id,
        provider: `simulated-${channel.toLowerCase()}`,
        latencyMs: 0,
        duplicate: true,
      };
    }

    const decision = this.limiterFor(channel).check(new Date());

    if (!decision.allowed) {
      logEvent(this.logger, 'provider.message.rate_limited', {
        tenantId: request.tenantId,
        campaignId: request.campaignId,
        notificationId: request.jobId,
        channel,
        correlationId: request.correlationId,
        status: 'RATE_LIMITED',
        recipient: address.masked,
        retryAfterSeconds: decision.retryAfterSeconds,
      });

      throw new ProviderRejection('rate limit exceeded', 429, decision.retryAfterSeconds);
    }

    const startedAt = Date.now();
    await sleep(this.latencyMs());
    const latencyMs = Date.now() - startedAt;

    if (this.random() < this.config.failureRate) {
      await this.record(channel, request, address, {
        id: randomUUID(),
        status: 'REJECTED',
        error: 'simulated provider failure',
        latencyMs,
      });

      logEvent(this.logger, 'provider.message.failed', {
        tenantId: request.tenantId,
        campaignId: request.campaignId,
        notificationId: request.jobId,
        channel,
        correlationId: request.correlationId,
        status: 'REJECTED',
        recipient: address.masked,
        latencyMs,
        reason: 'simulated provider failure',
      });

      throw new ProviderRejection('simulated provider failure', 503);
    }

    const messageId = randomUUID();

    try {
      await this.record(channel, request, address, {
        id: messageId,
        status: 'ACCEPTED',
        error: null,
        latencyMs,
      });
    } catch (error) {
      // Two workers can race the same key; the partial unique index lets one win and this
      // path returns the winner's receipt rather than failing the delivery.
      const winner = await this.acceptedFor(request).catch(() => null);

      if (winner !== null) {
        return {
          messageId: winner.id,
          provider: `simulated-${channel.toLowerCase()}`,
          latencyMs,
          duplicate: true,
        };
      }

      throw error;
    }

    logEvent(this.logger, 'provider.message.accepted', {
      tenantId: request.tenantId,
      campaignId: request.campaignId,
      notificationId: request.jobId,
      channel,
      correlationId: request.correlationId,
      status: 'ACCEPTED',
      recipient: address.masked,
      latencyMs,
      messageId,
    });

    return {
      messageId,
      provider: `simulated-${channel.toLowerCase()}`,
      latencyMs,
      duplicate: false,
    };
  }

  private async acceptedFor(request: ProviderSendRequest): Promise<{ id: string } | null> {
    if (request.idempotencyKey === null) {
      return null;
    }

    return this.prisma.providerMessage.findFirst({
      where: {
        tenantId: request.tenantId,
        idempotencyKey: request.idempotencyKey,
        status: 'ACCEPTED',
      },
      select: { id: true },
    });
  }

  private limiterFor(channel: Channel): FixedWindowRateLimiter {
    let limiter = this.limiters.get(channel);

    if (limiter === undefined) {
      limiter = new FixedWindowRateLimiter(this.config.rateLimitPerMinute);
      this.limiters.set(channel, limiter);
    }

    return limiter;
  }

  private latencyMs(): number {
    const { latencyMinMs, latencyMaxMs } = this.config;

    return latencyMinMs + Math.floor(this.random() * (latencyMaxMs - latencyMinMs + 1));
  }

  private async record(
    channel: Channel,
    request: ProviderSendRequest,
    address: ProviderAddress,
    outcome: {
      id: string;
      status: 'ACCEPTED' | 'REJECTED';
      error: string | null;
      latencyMs: number;
    },
  ): Promise<void> {
    await this.prisma.providerMessage.create({
      data: {
        id: outcome.id,
        tenantId: request.tenantId,
        campaignId: request.campaignId,
        jobId: request.jobId,
        channel,
        recipient: address.value,
        recipientMasked: address.masked,
        subject: request.subject,
        body: request.body,
        status: outcome.status,
        error: outcome.error,
        latencyMs: outcome.latencyMs,
        idempotencyKey: request.idempotencyKey,
      },
    });
  }
}

/**
 * The address this channel actually sends to. A missing or malformed address is the
 * provider refusing the message (422), which the worker must not retry.
 */
function addressFor(channel: Channel, request: ProviderSendRequest): ProviderAddress {
  try {
    if (channel === 'EMAIL') {
      const email = EmailAddress.create(request.recipient.email ?? '');
      return { value: email.value, masked: email.masked() };
    }

    if (channel === 'SMS') {
      const phone = PhoneNumber.create(request.recipient.phone ?? '');
      return { value: phone.value, masked: phone.masked() };
    }

    // Push has no addressing data in the upload, so the recipient id stands in for the
    // device token the real service would hold.
    const pushKey = request.recipient.recipientId.trim();

    if (pushKey.length === 0) {
      throw new DomainValidationError('recipientId', 'is required for push');
    }

    return { value: pushKey, masked: `${pushKey.slice(0, 1)}***` };
  } catch (error) {
    if (error instanceof DomainValidationError) {
      throw new ProviderRejection(
        `unusable ${channel.toLowerCase()} recipient: ${error.message}`,
        422,
      );
    }

    throw error;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });
}
