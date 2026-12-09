import { Logger } from '@nestjs/common';

import { logEvent } from '../observability/structured-log.js';
import type { EventPublisher, OutboxStore, PendingOutboxEvent } from './outbox.ports.js';

export interface OutboxRelayOptions {
  batchSize: number;
  intervalMs: number;
}

/**
 * Drains the transactional outbox (FR-20). Publishing after the commit - not inside it - is
 * the whole point: the event exists exactly when its state change exists, and a broker that
 * is down delays publication instead of losing the event or breaking the request.
 */
export class OutboxRelay {
  private readonly logger = new Logger(OutboxRelay.name);
  private stopped = false;
  private running: Promise<void> | null = null;

  constructor(
    private readonly store: OutboxStore,
    private readonly publisher: EventPublisher,
    private readonly options: OutboxRelayOptions,
  ) {}

  start(): void {
    if (this.running !== null) {
      return;
    }

    this.running = this.loop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.running;
    this.running = null;
  }

  /** One pass, exposed so a test can drive it without timers. */
  async tick(now: Date = new Date()): Promise<number> {
    const events = await this.store.pending(this.options.batchSize);

    if (events.length === 0) {
      return 0;
    }

    try {
      await this.publisher.publish(events);
    } catch (error) {
      // Still PENDING, one attempt further on: the next pass tries again.
      await this.store.markFailed(events.map((event: PendingOutboxEvent) => event.id));
      throw error;
    }

    await this.store.markPublished(
      events.map((event: PendingOutboxEvent) => event.id),
      now,
    );

    logEvent(this.logger, 'outbox.published', { count: events.length, status: 'PUBLISHED' });

    return events.length;
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      try {
        const published = await this.tick();

        if (published === this.options.batchSize) {
          continue; // a full batch means more is waiting
        }
      } catch (error) {
        logEvent(this.logger, 'outbox.relay.failed', {
          reason: error instanceof Error ? error.message : String(error),
        });
        await this.sleep(Math.max(this.options.intervalMs, 5_000));
        continue;
      }

      await this.sleep(this.options.intervalMs);
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      setTimeout(resolve, ms).unref?.();
    });
  }
}
