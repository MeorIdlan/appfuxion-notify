import { Injectable, Logger, Inject, type OnModuleDestroy } from '@nestjs/common';
import amqp, { type Channel, type ChannelModel, type ConsumeMessage } from 'amqplib';
import { CHANNELS } from '@appfuxion/shared';

import { logEvent } from '../../../observability/structured-log.js';
import { DELIVERY_CONFIG, type DeliveryConfig } from '../../delivery.config.js';
import {
  DeliveryConsumer,
  type DeliveryHandler,
  type QueuedDelivery,
} from '../../application/ports.js';
import { assertDeliveryTopology, deliveryQueueName } from './rabbit-topology.js';

/**
 * The consuming half of the broker (FR-13, FR-22). One consumer per channel with a bounded
 * prefetch: a channel whose provider is slow stops pulling work instead of piling it into
 * memory, which is the back-pressure the assessment asks for. A message is acked only
 * after its outcome is persisted.
 */
@Injectable()
export class RabbitDeliveryConsumer extends DeliveryConsumer implements OnModuleDestroy {
  private readonly logger = new Logger(RabbitDeliveryConsumer.name);
  private connection: ChannelModel | null = null;
  private stopped = false;

  constructor(@Inject(DELIVERY_CONFIG) private readonly config: DeliveryConfig) {
    super();
  }

  override async consume(handler: DeliveryHandler): Promise<void> {
    while (!this.stopped) {
      try {
        await this.consumeUntilClosed(handler);
      } catch (error) {
        if (this.stopped) {
          return;
        }

        logEvent(this.logger, 'delivery.worker.reconnecting', { reason: describe(error) });
        await sleep(2_000);
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  async close(): Promise<void> {
    this.stopped = true;
    const connection = this.connection;
    this.connection = null;

    if (connection !== null) {
      await connection.close().catch(() => undefined);
    }
  }

  private async consumeUntilClosed(handler: DeliveryHandler): Promise<void> {
    const connection = await amqp.connect(this.config.rabbitUrl);
    this.connection = connection;

    connection.on('error', (error: unknown) => {
      logEvent(this.logger, 'delivery.broker.failed', { reason: describe(error) });
    });

    const channel = await connection.createChannel();
    await assertDeliveryTopology(channel, this.config.queueMax);
    await channel.prefetch(this.config.prefetch);

    try {
      await Promise.all(
        CHANNELS.map(async (deliveryChannel) => {
          await channel.consume(
            deliveryQueueName(deliveryChannel),
            (message) => {
              if (message !== null) {
                void this.dispatch(channel, message, handler);
              }
            },
            { noAck: false },
          );
        }),
      );

      logEvent(this.logger, 'delivery.worker.started', {
        channels: CHANNELS.join(','),
        prefetch: this.config.prefetch,
      });

      // Resolves when the broker drops the channel or the worker is shut down.
      await new Promise<void>((resolve) => {
        channel.once('close', () => resolve());
        connection.once('close', () => resolve());
      });
    } finally {
      this.connection = null;
      await connection.close().catch(() => undefined);
    }
  }

  private async dispatch(
    channel: Channel,
    message: ConsumeMessage,
    handler: DeliveryHandler,
  ): Promise<void> {
    try {
      const job = JSON.parse(message.content.toString()) as QueuedDelivery;

      await handler(job);
      safeAck(channel, message);
    } catch (error) {
      // The handler throws only when persistence failed. Requeue: no work is lost, and the
      // queue's delivery limit stops a message that always fails from looping forever.
      logEvent(this.logger, 'delivery.worker.requeued', { reason: describe(error) });
      safeNack(channel, message);
    }
  }
}

function safeAck(channel: Channel, message: ConsumeMessage): void {
  try {
    channel.ack(message);
  } catch {
    // The channel closed; the broker will redeliver.
  }
}

function safeNack(channel: Channel, message: ConsumeMessage): void {
  try {
    channel.nack(message, false, true);
  } catch {
    // The channel closed; the broker will redeliver.
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
