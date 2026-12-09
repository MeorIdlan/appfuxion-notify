import { describe, expect, it } from 'vitest';

import { OutboxRelay } from './outbox-relay.js';
import { EventPublisher, OutboxStore, type PendingOutboxEvent } from './outbox.ports.js';

function event(id: string): PendingOutboxEvent {
  return {
    id,
    type: 'NotificationSent',
    tenantId: 'tenant-1',
    aggregateId: 'job-1',
    payload: { channel: 'EMAIL' },
    occurredAt: new Date('2026-12-09T00:00:00Z'),
    attempts: 0,
  };
}

class FakeStore extends OutboxStore {
  pendingEvents: PendingOutboxEvent[] = [];
  published: { ids: string[]; at: Date }[] = [];
  failed: string[][] = [];

  pending(): Promise<PendingOutboxEvent[]> {
    return Promise.resolve(this.pendingEvents);
  }

  markPublished(ids: string[], at: Date): Promise<void> {
    this.published.push({ ids, at });
    return Promise.resolve();
  }

  markFailed(ids: string[]): Promise<void> {
    this.failed.push(ids);
    return Promise.resolve();
  }
}

class FakePublisher extends EventPublisher {
  readonly events: PendingOutboxEvent[][] = [];
  error: Error | null = null;

  publish(events: PendingOutboxEvent[]): Promise<void> {
    this.events.push(events);

    return this.error === null ? Promise.resolve() : Promise.reject(this.error);
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

function build() {
  const store = new FakeStore();
  const publisher = new FakePublisher();

  return {
    relay: new OutboxRelay(store, publisher, { batchSize: 100, intervalMs: 1_000 }),
    store,
    publisher,
  };
}

describe('OutboxRelay', () => {
  it('publishes what is pending and marks exactly those rows', async () => {
    const { relay, store, publisher } = build();
    store.pendingEvents = [event('a'), event('b')];
    const now = new Date('2026-12-09T01:00:00Z');

    await expect(relay.tick(now)).resolves.toBe(2);

    expect(publisher.events).toEqual([store.pendingEvents]);
    expect(store.published).toEqual([{ ids: ['a', 'b'], at: now }]);
    expect(store.failed).toEqual([]);
  });

  it('does nothing when the outbox is empty', async () => {
    const { relay, publisher } = build();

    await expect(relay.tick()).resolves.toBe(0);
    expect(publisher.events).toEqual([]);
  });

  it('leaves the events pending, with an attempt counted, when the publish fails', async () => {
    const { relay, store, publisher } = build();
    store.pendingEvents = [event('a')];
    publisher.error = new Error('broker unavailable');

    await expect(relay.tick()).rejects.toThrow('broker unavailable');

    expect(store.failed).toEqual([['a']]);
    expect(store.published).toEqual([]);
  });
});
