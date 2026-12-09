import { Injectable, Logger, Inject, type OnModuleDestroy } from '@nestjs/common';
import amqp, { type ChannelModel, type ConfirmChannel } from 'amqplib';
import type { Channel } from '@appfuxion/shared';

import { logEvent } from '../../../observability/structured-log.js';
import { DELIVERY_CONFIG, type DeliveryConfig } from '../../delivery.config.js';
import { DeliveryQueue, type QueuedDelivery } from '../../application/ports.js';
import {
  DELIVERY_EXCHANGE,
  assertDeliveryTopology,
  deliveryQueueName,
  deliveryRoutingKey,
  retryQueueName,
} from './rabbit-topology.js';

/**
 * The publishing half of the broker (FR-13). Publisher confirms mean the feeder moves on
 * only once RabbitMQ has taken the message, so a job is never marked "handed over" on a
 * publish the broker dropped.
 */
@Injectable()
export class RabbitDeliveryQueue extends DeliveryQueue implements OnModuleDestroy {
  private readonly logger = new Logger(RabbitDeliveryQueue.name);
  private channelPromise: Promise<ConfirmChannel> | null = null;
  private connection: ChannelModel | null = null;

  constructor(@Inject(DELIVERY_CONFIG) private readonly config: DeliveryConfig) {
    super();
  }

  override async backlog(channel: Channel): Promise<number> {
    const amqpChannel = await this.channel();

    // A passive declare: it asserts nothing and answers with the queue's current depth. It throws
    // if the queue is missing, which the caller treats as "unknown, carry on".
    const queue = await amqpChannel.checkQueue(deliveryQueueName(channel));

    return queue.messageCount;
  }

  override async publish(jobs: QueuedDelivery[]): Promise<void> {
    if (jobs.length === 0) {
      return;
    }

    const channel = await this.channel();

    try {
      for (const job of jobs) {
        channel.publish(
          DELIVERY_EXCHANGE,
          deliveryRoutingKey(job.channel),
          Buffer.from(JSON.stringify(job)),
          {
            persistent: true,
            contentType: 'application/json',
            messageId: `${job.jobId}:${job.retryCount}`,
            timestamp: Math.floor(Date.now() / 1000),
          },
        );
      }

      await channel.waitForConfirms();
    } catch (error) {
      // The channel is suspect; drop it so the next call reconnects.
      this.channelPromise = null;
      throw error;
    }
  }

  override async publishRetry(job: QueuedDelivery, step: number): Promise<void> {
    const channel = await this.channel();

    try {
      // The default exchange routes by queue name; no extra binding to keep in sync.
      channel.publish('', retryQueueName(job.channel, step), Buffer.from(JSON.stringify(job)), {
        persistent: true,
        contentType: 'application/json',
        messageId: `${job.jobId}:${step}`,
        timestamp: Math.floor(Date.now() / 1000),
      });

      await channel.waitForConfirms();
    } catch (error) {
      this.channelPromise = null;
      throw error;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  async close(): Promise<void> {
    this.channelPromise = null;
    const connection = this.connection;
    this.connection = null;

    if (connection !== null) {
      await connection.close().catch(() => undefined);
    }
  }

  private async channel(): Promise<ConfirmChannel> {
    if (this.channelPromise === null) {
      this.channelPromise = this.connect().catch((error: unknown) => {
        this.channelPromise = null;
        throw error;
      });
    }

    return this.channelPromise;
  }

  private async connect(): Promise<ConfirmChannel> {
    const connection = await amqp.connect(this.config.rabbitUrl);
    this.connection = connection;

    connection.on('error', (error: unknown) => {
      logEvent(this.logger, 'delivery.broker.failed', { reason: describe(error) });
    });
    connection.on('close', () => {
      this.connection = null;
      this.channelPromise = null;
    });

    const channel = await connection.createConfirmChannel();
    channel.on('error', (error: unknown) => {
      logEvent(this.logger, 'delivery.broker.failed', { reason: describe(error) });
    });
    channel.on('close', () => {
      this.channelPromise = null;
    });

    await assertDeliveryTopology(channel, this.config.queueMax);

    return channel;
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
