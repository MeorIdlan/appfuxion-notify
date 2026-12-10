import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';
import type { Channel } from '@appfuxion/shared';

import { Notification } from '../domain/notification.js';
import { TenantId } from '../../shared/domain/tenant-id.js';
import { RuleEngine, type Rule, type RuleOutcome } from '../../rules/domain/rule.js';
import type { NotificationRuleContext } from '../../rules/domain/contexts.js';
import { ChannelCircuitBreaker } from './circuit-breaker.js';
import { DeliveryWorker } from './delivery-worker.js';
import {
  DeliveryConsumer,
  DeliveryQueue,
  DeliveryStore,
  ProviderClient,
  ProviderError,
  RateLimiter,
  RateLimiterError,
  type ClaimedDelivery,
  type DeliveryHandler,
  type ProviderRequest,
  type ProviderResult,
  type QueuedDelivery,
} from './ports.js';

const queued: QueuedDelivery = {
  jobId: 'job-1',
  tenantId: randomUUID(),
  campaignId: 'campaign-1',
  channel: 'EMAIL',
  retryCount: 0,
  correlationId: null,
};

function claimedDelivery(retryCount = 0): ClaimedDelivery {
  return {
    notification: Notification.rehydrate(
      {
        id: 'job-1',
        tenantId: queued.tenantId,
        campaignId: 'campaign-1',
        recipientId: 'recipient-1',
        channel: 'EMAIL',
        status: 'PROCESSING',
        retryCount,
        scheduledAt: new Date('2026-12-09T00:00:00Z'),
        idempotencyKey: 'key-1',
      },
      TenantId.create(queued.tenantId),
    ),
    jobId: 'job-1',
    tenantId: queued.tenantId,
    campaignId: 'campaign-1',
    channel: 'EMAIL',
    attempt: retryCount + 1,
    recipient: {
      recipientId: 'r-42',
      email: 'r42@example.com',
      phone: null,
      timezone: 'Asia/Kuala_Lumpur',
    },
    campaignName: 'Winter sale',
    template: 'Hello {{recipientId}}',
    transactional: false,
    correlationId: null,
  };
}

class FakeStore extends DeliveryStore {
  claimed: ClaimedDelivery | null = claimedDelivery();
  sent: { claimed: ClaimedDelivery; result: ProviderResult }[] = [];
  failures: { claimed: ClaimedDelivery; error: ProviderError }[] = [];
  deferred: ClaimedDelivery[] = [];
  decided: ClaimedDelivery[] = [];
  failRecordSent: Error | null = null;
  claims = 0;

  claim(): Promise<ClaimedDelivery | null> {
    this.claims += 1;
    return Promise.resolve(this.claimed);
  }

  recordRuleDecision(claimed: ClaimedDelivery): Promise<void> {
    this.decided.push(claimed);
    return Promise.resolve();
  }

  recordDeferred(claimed: ClaimedDelivery): Promise<void> {
    this.deferred.push(claimed);
    return Promise.resolve();
  }

  recordSent(claimed: ClaimedDelivery, result: ProviderResult): Promise<void> {
    if (this.failRecordSent !== null) {
      return Promise.reject(this.failRecordSent);
    }

    this.sent.push({ claimed, result });
    return Promise.resolve();
  }

  recordFailure(claimed: ClaimedDelivery, error: ProviderError): Promise<void> {
    this.failures.push({ claimed, error });
    return Promise.resolve();
  }

  leaseDueJobs(): Promise<QueuedDelivery[]> {
    return Promise.resolve([]);
  }

  recoverStalled(): Promise<number> {
    return Promise.resolve(0);
  }

  releaseLease(): Promise<void> {
    return Promise.resolve();
  }

  completeFinishedCampaigns(): Promise<number> {
    return Promise.resolve(0);
  }
}

class FakeProvider extends ProviderClient {
  readonly requests: ProviderRequest[] = [];
  result: ProviderResult = {
    messageId: 'm-1',
    provider: 'email',
    acceptedAt: new Date(),
    duplicate: false,
  };
  error: Error | null = null;

  send(request: ProviderRequest): Promise<ProviderResult> {
    this.requests.push(request);

    return this.error === null ? Promise.resolve(this.result) : Promise.reject(this.error);
  }
}

class FakeConsumer extends DeliveryConsumer {
  handler: DeliveryHandler | null = null;

  consume(handler: DeliveryHandler): Promise<void> {
    this.handler = handler;
    return Promise.resolve();
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

class FakeQueue extends DeliveryQueue {
  readonly retries: { job: QueuedDelivery; step: number }[] = [];
  failRetry: Error | null = null;

  publish(): Promise<void> {
    return Promise.resolve();
  }

  backlog(): Promise<number> {
    return Promise.resolve(0);
  }

  publishRetry(job: QueuedDelivery, step: number): Promise<void> {
    this.retries.push({ job, step });

    return this.failRetry === null ? Promise.resolve() : Promise.reject(this.failRetry);
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

class FakeLimiter extends RateLimiter {
  readonly acquired: string[] = [];
  error: Error | null = null;

  acquire(channel: Channel): Promise<void> {
    this.acquired.push(channel);
    return this.error === null ? Promise.resolve() : Promise.reject(this.error);
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

function ruleReturning(outcome: RuleOutcome | null, name = 'stub'): Rule<NotificationRuleContext> {
  return { name, evaluate: () => outcome };
}

function build(rules: Rule<NotificationRuleContext>[] = [], breaker?: ChannelCircuitBreaker) {
  const store = new FakeStore();
  const provider = new FakeProvider();
  const queue = new FakeQueue();
  const limiter = new FakeLimiter();
  const activeBreaker =
    breaker ?? new ChannelCircuitBreaker({ failureThreshold: 3, openMs: 30_000 });

  return {
    worker: new DeliveryWorker(
      store,
      new FakeConsumer(),
      provider,
      queue,
      limiter,
      activeBreaker,
      new RuleEngine(rules),
    ),
    store,
    provider,
    queue,
    limiter,
    breaker: activeBreaker,
  };
}

describe('DeliveryWorker', () => {
  it('renders the template and records a successful send', async () => {
    const { worker, store, provider, limiter } = build();
    const delivery = store.claimed;

    await worker.handle(queued);

    expect(limiter.acquired).toEqual(['EMAIL']);

    expect(provider.requests).toEqual([
      expect.objectContaining({
        channel: 'EMAIL',
        subject: 'Winter sale',
        body: 'Hello r-42',
        idempotencyKey: 'key-1',
        recipient: { recipientId: 'r-42', email: 'r42@example.com', phone: null },
      }),
    ]);
    expect(delivery?.notification.currentStatus).toBe('SENT');
    expect(store.sent).toHaveLength(1);
    expect(store.sent[0]?.result.messageId).toBe('m-1');
    expect(store.failures).toEqual([]);
  });

  it('records a duplicate receipt as a send, not a second message', async () => {
    const { worker, store, provider } = build();
    provider.result = {
      messageId: 'm-original',
      provider: 'email',
      acceptedAt: new Date(),
      duplicate: true,
    };

    await worker.handle(queued);

    expect(store.claimed?.notification.currentStatus).toBe('SENT');
    expect(store.sent[0]?.result).toMatchObject({ messageId: 'm-original', duplicate: true });
    expect(store.failures).toEqual([]);
  });

  it('does nothing when another worker already claimed the job', async () => {
    const { worker, store, provider } = build();
    store.claimed = null;

    await worker.handle(queued);

    expect(store.claims).toBe(1);
    expect(provider.requests).toEqual([]);
    expect(store.sent).toEqual([]);
    expect(store.failures).toEqual([]);
  });

  it('defers the job instead of spinning on the broker when the quota is spent', async () => {
    const { worker, store, provider, limiter } = build();
    limiter.error = new RateLimiterError('no EMAIL token within 30000 ms', 45_000);

    await worker.handle(queued);

    expect(store.claims).toBe(1);
    expect(store.deferred).toHaveLength(1);
    expect(store.deferred[0]?.notification.currentStatus).toBe('DELAYED');
    expect(store.deferred[0]?.notification.currentScheduledAt.getTime()).toBeGreaterThan(
      Date.now() + 40_000,
    );
    expect(provider.requests).toEqual([]);
    expect(store.failures).toEqual([]);
    expect(store.sent).toEqual([]);
  });

  it('schedules a retryable refusal on the retry lane instead of failing the job', async () => {
    const { worker, store, provider, queue } = build();
    provider.error = new ProviderError('provider responded 503', true, 'email');

    await worker.handle(queued);

    const notification = store.claimed?.notification;
    expect(notification?.currentStatus).toBe('PENDING');
    expect(notification?.currentRetryCount).toBe(1);
    expect(notification?.currentScheduledAt.getTime()).toBeGreaterThan(Date.now());
    expect(store.failures).toHaveLength(1);
    expect(store.failures[0]?.error).toMatchObject({
      message: 'provider responded 503',
      retryable: true,
    });
    expect(queue.retries).toHaveLength(1);
    expect(queue.retries[0]?.step).toBe(1);
    expect(queue.retries[0]?.job).toMatchObject({ jobId: 'job-1', retryCount: 1 });
    expect(store.sent).toEqual([]);
  });

  it('fails a refusal the provider will never accept, without a retry', async () => {
    const { worker, store, provider, queue } = build();
    provider.error = new ProviderError('provider responded 422', false, 'email');

    await worker.handle(queued);

    expect(store.claimed?.notification.currentStatus).toBe('FAILED');
    expect(store.claimed?.notification.currentRetryCount).toBe(1);
    expect(queue.retries).toEqual([]);
  });

  it('stops retrying once the budget is spent', async () => {
    const { worker, store, provider, queue } = build();
    store.claimed = claimedDelivery(4);
    provider.error = new ProviderError('provider responded 503', true, 'email');

    await worker.handle(queued);

    expect(store.claimed?.notification.currentStatus).toBe('FAILED');
    expect(store.claimed?.notification.currentRetryCount).toBe(5);
    expect(queue.retries).toEqual([]);
  });

  it('keeps the database schedule when the retry lane is unavailable', async () => {
    const { worker, store, provider, queue } = build();
    provider.error = new ProviderError('provider responded 503', true, 'email');
    queue.failRetry = new Error('broker unavailable');

    await expect(worker.handle(queued)).resolves.toBeUndefined();
    expect(store.claimed?.notification.currentStatus).toBe('PENDING');
  });

  it('treats an unexpected error as a retryable provider failure', async () => {
    const { worker, store, provider } = build();
    provider.error = new Error('socket hang up');

    await worker.handle(queued);

    expect(store.failures[0]?.error.retryable).toBe(true);
    expect(store.claimed?.notification.currentStatus).toBe('PENDING');
  });

  it('parks a job as DELAYED while its channel circuit is open', async () => {
    const { worker, store, provider, limiter, breaker } = build();

    for (let attempt = 0; attempt < 3; attempt += 1) {
      breaker.recordFailure('EMAIL', true);
    }

    await worker.handle(queued);

    expect(provider.requests).toEqual([]);
    expect(limiter.acquired).toEqual([]);
    expect(store.claimed?.notification.currentStatus).toBe('DELAYED');
    expect(store.deferred).toHaveLength(1);
    expect(store.deferred[0]?.notification.currentScheduledAt.getTime()).toBeGreaterThan(
      Date.now(),
    );
  });

  it('opens the circuit after consecutive retryable failures and stops calling', async () => {
    const { worker, store, provider, breaker } = build();
    provider.error = new ProviderError('provider responded 503', true, 'email');

    for (let attempt = 0; attempt < 3; attempt += 1) {
      store.claimed = claimedDelivery(attempt);
      await worker.handle(queued);
    }

    expect(breaker.isOpen('EMAIL')).toBe(true);

    provider.error = null;
    store.claimed = claimedDelivery(3);
    const callsBefore = provider.requests.length;

    await worker.handle(queued);

    expect(provider.requests).toHaveLength(callsBefore);
    expect(store.deferred).toHaveLength(1);
  });

  it('does not open the circuit for a refusal the provider answered normally', async () => {
    const { worker, store, provider, breaker } = build();
    provider.error = new ProviderError('unusable recipient', false, 'email');

    for (let attempt = 0; attempt < 5; attempt += 1) {
      store.claimed = claimedDelivery(attempt);
      await worker.handle(queued);
    }

    expect(breaker.isOpen('EMAIL')).toBe(false);
  });

  it('propagates a persistence failure so the broker redelivers the message', async () => {
    const { worker, store } = build();
    store.failRecordSent = new Error('database is down');

    await expect(worker.handle(queued)).rejects.toThrow('database is down');
    expect(store.failures).toEqual([]);
  });

  it('skips a message a rule opts out of, without calling the provider', async () => {
    const { worker, store, provider } = build([
      ruleReturning({ action: 'SKIP', reason: 'recipient opted out' }, 'suppression'),
    ]);

    await worker.handle(queued);

    expect(provider.requests).toEqual([]);
    expect(store.sent).toEqual([]);
    expect(store.decided).toHaveLength(1);
    expect(store.claimed?.notification.currentStatus).toBe('SKIPPED');
    expect(store.claimed?.notification.pullEvents()).toEqual([
      expect.objectContaining({
        type: 'NotificationSkipped',
        payload: { reason: 'recipient opted out', retryCount: 0 },
      }),
    ]);
  });

  it('discards a message a rule calls a duplicate', async () => {
    const { worker, store, provider } = build([
      ruleReturning({ action: 'DISCARD', reason: 'sent in the last 5 minutes' }, 'dedup'),
    ]);

    await worker.handle(queued);

    expect(provider.requests).toEqual([]);
    expect(store.decided).toHaveLength(1);
    expect(store.claimed?.notification.currentStatus).toBe('DISCARDED');
    expect(store.claimed?.notification.pullEvents()).toEqual([
      expect.objectContaining({ type: 'NotificationDiscarded' }),
    ]);
  });

  it('defers a message until the moment a rule names, without using the retry lane', async () => {
    const until = new Date('2026-12-10T08:00:00Z');
    const { worker, store, provider, queue } = build([
      ruleReturning({ action: 'DELAY', reason: 'quiet hours', delayUntil: until }, 'quiet-hours'),
    ]);

    await worker.handle(queued);

    expect(provider.requests).toEqual([]);
    expect(queue.retries).toEqual([]);
    expect(store.decided).toHaveLength(1);
    expect(store.claimed?.notification.currentStatus).toBe('DELAYED');
    expect(store.claimed?.notification.currentScheduledAt).toEqual(until);
  });

  it('releases a probe when the quota turns the call away, so the circuit can re-probe', async () => {
    const clock = { now: 0 };
    const breaker = new ChannelCircuitBreaker(
      { failureThreshold: 3, openMs: 30_000 },
      () => clock.now,
    );
    const { worker, limiter } = build([], breaker);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      breaker.recordFailure('EMAIL', true);
    }
    clock.now = 30_000;

    limiter.error = new RateLimiterError('no EMAIL token within 30000 ms', 45_000);
    await worker.handle(queued);

    expect(breaker.allow('EMAIL')).toBe(true); // the probe was released, not stuck in flight
  });

  it('releases a probe when a rule ends the attempt without calling the provider', async () => {
    const clock = { now: 0 };
    const breaker = new ChannelCircuitBreaker(
      { failureThreshold: 3, openMs: 30_000 },
      () => clock.now,
    );
    const { worker } = build(
      [ruleReturning({ action: 'SKIP', reason: 'recipient opted out' }, 'suppression')],
      breaker,
    );

    for (let attempt = 0; attempt < 3; attempt += 1) {
      breaker.recordFailure('EMAIL', true);
    }
    clock.now = 30_000;

    await worker.handle(queued);

    expect(breaker.allow('EMAIL')).toBe(true); // the probe was released, not stuck in flight
  });

  it('leaves the message unacknowledged when a rule cannot decide', async () => {
    const broken: Rule<NotificationRuleContext> = {
      name: 'broken',
      evaluate: () => Promise.reject(new Error('rules store unavailable')),
    };
    const { worker, store, provider } = build([broken]);

    await expect(worker.handle(queued)).rejects.toThrow('rules store unavailable');
    expect(provider.requests).toEqual([]);
    expect(store.sent).toEqual([]);
    expect(store.decided).toEqual([]);
  });

  it('releases a probe when a rule throws instead of deciding', async () => {
    const clock = { now: 0 };
    const breaker = new ChannelCircuitBreaker(
      { failureThreshold: 3, openMs: 30_000 },
      () => clock.now,
    );
    const broken: Rule<NotificationRuleContext> = {
      name: 'broken',
      evaluate: () => Promise.reject(new Error('rules store unavailable')),
    };
    const { worker } = build([broken], breaker);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      breaker.recordFailure('EMAIL', true);
    }
    clock.now = 30_000;

    await expect(worker.handle(queued)).rejects.toThrow('rules store unavailable');

    expect(breaker.allow('EMAIL')).toBe(true); // the probe was released even though the call threw
  });
});
