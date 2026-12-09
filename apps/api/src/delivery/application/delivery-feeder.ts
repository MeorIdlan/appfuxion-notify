import { Logger } from '@nestjs/common';

import { logEvent } from '../../observability/structured-log.js';
import type { DeliveryConfig } from '../delivery.config.js';
import type { DeliveryQueue, DeliveryStore, QueuedDelivery } from './ports.js';

/**
 * The feeder (FR-13, FR-21). It reads due jobs out of Postgres and hands batches to the
 * broker in waves, so broker memory is a function of the batch size, never of campaign
 * size. A job is leased before it is published: a second pass skips work already in
 * flight, and a lease older than the timeout is published again - at-least-once, with the
 * claim in the worker making a duplicate harmless.
 */
export class DeliveryFeeder {
  private readonly logger = new Logger(DeliveryFeeder.name);
  private stopped = false;
  private running: Promise<void> | null = null;

  constructor(
    private readonly store: DeliveryStore,
    private readonly queue: DeliveryQueue,
    private readonly config: DeliveryConfig,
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
    const recovered = await this.store.recoverStalled(now, this.config.processingTimeoutMs);

    if (recovered > 0) {
      logEvent(this.logger, 'delivery.feed.recovered', { count: recovered, status: 'PENDING' });
    }

    const completed = await this.store.completeFinishedCampaigns();

    if (completed > 0) {
      logEvent(this.logger, 'delivery.feed.completed', { count: completed, status: 'COMPLETED' });
    }

    const jobs = await this.store.leaseDueJobs(this.config.feedBatchSize, now);

    if (jobs.length === 0) {
      return 0;
    }

    try {
      await this.queue.publish(jobs);
    } catch (error) {
      // Nothing was confirmed: give the jobs back so the next pass retries them at once.
      await this.store.releaseLease(jobs.map((job: QueuedDelivery) => job.jobId));
      throw error;
    }

    logEvent(this.logger, 'delivery.feed.published', {
      count: jobs.length,
      status: 'PENDING',
      channels: summariseChannels(jobs),
    });

    return jobs.length;
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      try {
        const published = await this.tick();

        if (published === this.config.feedBatchSize) {
          continue; // a full batch means more is due: keep the wave moving
        }
      } catch (error) {
        logEvent(this.logger, 'delivery.feed.failed', {
          reason: error instanceof Error ? error.message : String(error),
        });
        await this.sleep(Math.max(this.config.feedIntervalMs, 5_000));
        continue;
      }

      await this.sleep(this.config.feedIntervalMs);
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      setTimeout(resolve, ms).unref?.();
    });
  }
}

function summariseChannels(jobs: QueuedDelivery[]): string {
  const counts = new Map<string, number>();

  for (const job of jobs) {
    counts.set(job.channel, (counts.get(job.channel) ?? 0) + 1);
  }

  return JSON.stringify(Object.fromEntries(counts));
}
