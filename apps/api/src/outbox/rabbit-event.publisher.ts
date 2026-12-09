import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import amqp, { type ChannelModel, type ConfirmChannel } from 'amqplib';

import { logEvent } from '../observability/structured-log.js';
import { DELIVERY_CONFIG, type DeliveryConfig } from '../delivery/delivery.config.js';
import {
  EVENTS_EXCHANGE,
  assertDeliveryTopology,
} from '../delivery/infrastructure/rabbit/rabbit-topology.js';
import { EventPublisher, type PendingOutboxEvent } from './outbox.ports.js';

/**
 * Publishes domain events with publisher confirms (FR-20). The relay marks a row PUBLISHED
 * only after this resolves, so "committed but not published" cannot happen silently: an
 * event whose publish failed stays PENDING and is retried on the next pass.
 */
@Injectable()
export class RabbitEventPublisher extends EventPublisher implements OnModuleDestroy {
  private readonly logger = new Logger(RabbitEventPublisher.name);
  private channelPromise: Promise<ConfirmChannel> | null = null;
  private connection: ChannelModel | null = null;

  constructor(@Inject(DELIVERY_CONFIG) private readonly config: DeliveryConfig) {
    super();
  }

  override async publish(events: PendingOutboxEvent[]): Promise<void> {
    if (events.length === 0) {
      return;
    }

    const channel = await this.channel();

    try {
      for (const event of events) {
        channel.publish(EVENTS_EXCHANGE, event.type, Buffer.from(JSON.stringify(event)), {
          persistent: true,
          contentType: 'application/json',
          messageId: event.id,
          timestamp: Math.floor(Date.now() / 1000),
          headers: {
            tenantId: event.tenantId,
            aggregateId: event.aggregateId,
            occurredAt: event.occurredAt.toISOString(),
          },
        });
      }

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
      logEvent(this.logger, 'outbox.broker.failed', { reason: describe(error) });
    });
    connection.on('close', () => {
      this.connection = null;
      this.channelPromise = null;
    });

    const channel = await connection.createConfirmChannel();
    channel.on('error', (error: unknown) => {
      logEvent(this.logger, 'outbox.broker.failed', { reason: describe(error) });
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
