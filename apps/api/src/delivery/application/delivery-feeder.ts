import { Logger } from '@nestjs/common';
import { CHANNELS, type Channel } from '@appfuxion/shared';

import { logEvent } from '../../observability/structured-log.js';
import type { DeliveryConfig } from '../delivery.config.js';
import { effectiveHighWater } from './back-pressure.js';
import type { DeliveryQueue, DeliveryStore, QueuedDelivery } from './ports.js';

/** How far back the feeder looks to measure its own publish rate. */
const RATE_WINDOW_MS = 15_000;

/**
 * The feeder (FR-13, FR-21, FR-33). It reads due jobs out of Postgres and hands batches to the
 * broker in waves, so broker memory is a function of the batch size, never of campaign size. A job
 * is leased before it is published: a second pass skips work already in flight, and a lease older
 * than the timeout is published again - at-least-once, with the claim in the worker making a
 * duplicate harmless.
 *
 * The wave is also the first pressure valve: a channel whose queue is deep is not fed at all until
 * it drains below the low-water mark, because a queue that keeps growing is the one honest signal
 * that the producer has outrun the provider.
 */
export class DeliveryFeeder {
  private readonly logger = new Logger(DeliveryFeeder.name);
  private stopped = false;
  private running: Promise<void> | null = null;
  /** Channels paused for back-pressure; kept between passes so the threshold has hysteresis. */
  private readonly paused = new Set<Channel>();
  /** Publish-rate history over the last few seconds, for the lease-derived high-water mark. */
  private readonly history: { at: number; total: number }[] = [];
  private publishedTotal = 0;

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

    const highWater = effectiveHighWater(this.publishRate(now), this.config);
    const open = await this.openChannels(highWater);

    if (open.length === 0) {
      return 0;
    }

    const jobs = await this.store.leaseDueJobs(this.config.feedBatchSize, now, open);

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

    this.publishedTotal += jobs.length;

    logEvent(this.logger, 'delivery.feed.published', {
      count: jobs.length,
      status: 'PENDING',
      channels: summariseChannels(jobs),
    });

    return jobs.length;
  }

  /**
   * The feeder's own publish rate over the recent window. It includes the pauses between passes, so
   * it is the sustained rate the consumer allows - which is exactly the number the high-water mark
   * needs: a backlog longer than a lease is work handed out twice.
   */
  private publishRate(now: Date): number {
    const at = now.getTime();
    this.history.push({ at, total: this.publishedTotal });

    // Keep one sample older than the window so the rate spans at least the window, and drop the
    // rest: a short history is what makes the rate react to a change in consumer speed.
    while (this.history.length > 2 && (this.history[1]?.at ?? at) <= at - RATE_WINDOW_MS) {
      this.history.shift();
    }

    const oldest = this.history[0];

    if (oldest === undefined || this.history.length < 2) {
      return 0;
    }

    const seconds = (at - oldest.at) / 1_000;

    return seconds > 0 ? (this.publishedTotal - oldest.total) / seconds : 0;
  }

  /**
   * The channels the feeder may publish to this pass. A channel that reaches the high-water mark is
   * paused until it drains below the low-water mark: reacting to every message would make the
   * feeder oscillate on the line, and a queue pinned at 5,000 is not a queue that recovered.
   *
   * A depth we cannot read is not a reason to stop feeding - publishing will fail loudly if the
   * broker is really gone, and a passive declare can fail transiently while the queue is fine.
   */
  private async openChannels(highWater: number): Promise<Channel[]> {
    const open: Channel[] = [];

    for (const channel of CHANNELS) {
      let depth: number;

      try {
        depth = await this.queue.backlog(channel);
      } catch (error) {
        this.paused.delete(channel);
        logEvent(this.logger, 'delivery.feed.depth_failed', {
          channel,
          reason: error instanceof Error ? error.message : String(error),
        });
        open.push(channel);
        continue;
      }

      if (this.paused.has(channel)) {
        if (depth >= this.config.queueLowWater) {
          continue;
        }

        this.paused.delete(channel);
        logEvent(this.logger, 'delivery.feed.resumed', { channel, depth, status: 'OPEN' });
      } else if (depth >= highWater) {
        this.paused.add(channel);
        logEvent(this.logger, 'delivery.feed.paused', {
          channel,
          depth,
          status: 'CLOSED',
          highWater,
        });
        continue;
      }

      open.push(channel);
    }

    return open;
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
