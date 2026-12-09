import type { Channel as AmqpChannel } from 'amqplib';
import { CHANNELS, type Channel } from '@appfuxion/shared';

/**
 * The broker topology (FR-13, FR-21). One direct exchange, one quorum queue per channel,
 * and a dead-letter exchange every queue falls back to. Quorum queues survive a broker
 * restart and support a delivery limit, which is what stops a poison message from being
 * requeued forever.
 */
export const DELIVERY_EXCHANGE = 'notify.delivery';
export const DELIVERY_DEAD_LETTER_EXCHANGE = 'notify.dlx';
export const DELIVERY_DEAD_LETTER_QUEUE = 'delivery.dlq';

/** How many times a message may be redelivered before the broker dead-letters it. */
export const DELIVERY_LIMIT = 5;

export function deliveryQueueName(channel: Channel): string {
  return `delivery.${channel.toLowerCase()}`;
}

export function deliveryRoutingKey(channel: Channel): string {
  return channel.toLowerCase();
}

/** Declared by both the publisher and the consumer: idempotent, and either may start first. */
export async function assertDeliveryTopology(channel: AmqpChannel): Promise<void> {
  await channel.assertExchange(DELIVERY_EXCHANGE, 'direct', { durable: true });
  await channel.assertExchange(DELIVERY_DEAD_LETTER_EXCHANGE, 'fanout', { durable: true });
  await channel.assertQueue(DELIVERY_DEAD_LETTER_QUEUE, { durable: true });
  await channel.bindQueue(DELIVERY_DEAD_LETTER_QUEUE, DELIVERY_DEAD_LETTER_EXCHANGE, '');

  for (const deliveryChannel of CHANNELS) {
    const queue = deliveryQueueName(deliveryChannel);

    await channel.assertQueue(queue, {
      durable: true,
      arguments: {
        'x-queue-type': 'quorum',
        'x-dead-letter-exchange': DELIVERY_DEAD_LETTER_EXCHANGE,
        'x-delivery-limit': DELIVERY_LIMIT,
      },
    });
    await channel.bindQueue(queue, DELIVERY_EXCHANGE, deliveryRoutingKey(deliveryChannel));
  }
}
