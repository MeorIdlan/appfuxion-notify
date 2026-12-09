import type { Channel as AmqpChannel } from 'amqplib';
import { CHANNELS, type Channel } from '@appfuxion/shared';

import { MAX_DELIVERY_ATTEMPTS, backoffFor } from '../../domain/notification.js';

/**
 * The broker topology (FR-13, FR-21, FR-33). One direct exchange, one quorum queue per channel,
 * and a dead-letter exchange every queue falls back to. Quorum queues survive a broker restart and
 * support a delivery limit, which is what stops a poison message from being requeued forever.
 */
export const DELIVERY_EXCHANGE = 'notify.delivery';
export const DELIVERY_DEAD_LETTER_EXCHANGE = 'notify.dlx';
export const DELIVERY_DEAD_LETTER_QUEUE = 'delivery.dlq';

/**
 * Delivery queues carry a topology version in their name. RabbitMQ refuses to redeclare an
 * existing queue with different arguments, and this release gives the queues a maximum length, so
 * the old names cannot be reused. The previous queues are drained by the workers still running the
 * old release and then deleted by an operator (`docs/scaling.md` §4.3) - a runbook step, not a
 * silent redeclare failure at 3 a.m.
 */
export const DELIVERY_QUEUE_VERSION = 'v2';

/** Domain events leave the outbox through this topic exchange (FR-20). */
export const EVENTS_EXCHANGE = 'notify.events';
export const EVENTS_AUDIT_QUEUE = 'notify.events.audit';

/** How many times a message may be redelivered before the broker dead-letters it. */
export const DELIVERY_LIMIT = 5;

/** A retry can only follow attempts 1..4; the fifth failure is terminal (FR-14). */
export const MAX_RETRY_STEP = MAX_DELIVERY_ATTEMPTS - 1;

export function deliveryQueueName(channel: Channel): string {
  return `delivery.${channel.toLowerCase()}.${DELIVERY_QUEUE_VERSION}`;
}

export function deliveryRoutingKey(channel: Channel): string {
  return channel.toLowerCase();
}

/**
 * The retry lane (FR-14, system design 4.3). One delay queue per backoff step, because a
 * shared queue with mixed TTLs lets a long-delay message block the short ones behind it.
 * A message waits out its TTL and is dead-lettered back to its channel's queue, so a retry
 * costs no polling and fresh traffic stays ahead of the retry backlog.
 */
export function retryQueueName(channel: Channel, step: number): string {
  return `delivery.${channel.toLowerCase()}.retry.${step}`;
}

/**
 * Declared by both the publisher and the consumer: idempotent, and either may start first.
 *
 * `maxLength` is the hard ceiling the feeder's high-water mark keeps out of reach in normal
 * operation (FR-33). Overflow is `reject-publish-dlx`: the broker refuses a publish it cannot
 * hold and dead-letters it, so a runaway producer is visible and bounded instead of eating memory
 * until the broker dies. The feeder treats the refusal as back-pressure.
 */
export async function assertDeliveryTopology(
  channel: AmqpChannel,
  maxLength: number,
): Promise<void> {
  await channel.assertExchange(DELIVERY_EXCHANGE, 'direct', { durable: true });
  await channel.assertExchange(DELIVERY_DEAD_LETTER_EXCHANGE, 'fanout', { durable: true });
  await channel.assertQueue(DELIVERY_DEAD_LETTER_QUEUE, { durable: true });
  await channel.bindQueue(DELIVERY_DEAD_LETTER_QUEUE, DELIVERY_DEAD_LETTER_EXCHANGE, '');

  // The outbox relay publishes here; the audit queue is the proof the events arrive and a
  // place a real consumer (analytics, billing) binds its own queue to later.
  await channel.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
  await channel.assertQueue(EVENTS_AUDIT_QUEUE, { durable: true });
  await channel.bindQueue(EVENTS_AUDIT_QUEUE, EVENTS_EXCHANGE, '#');

  for (const deliveryChannel of CHANNELS) {
    const queue = deliveryQueueName(deliveryChannel);

    await channel.assertQueue(queue, {
      durable: true,
      arguments: {
        'x-queue-type': 'quorum',
        'x-dead-letter-exchange': DELIVERY_DEAD_LETTER_EXCHANGE,
        'x-delivery-limit': DELIVERY_LIMIT,
        'x-max-length': maxLength,
        'x-overflow': 'reject-publish-dlx',
      },
    });
    await channel.bindQueue(queue, DELIVERY_EXCHANGE, deliveryRoutingKey(deliveryChannel));

    // Classic queues: the delay lane needs a per-queue TTL, which quorum queues do not take.
    // Changing the backoff means these arguments change, and RabbitMQ refuses a redeclare
    // with different arguments - delete the retry queues (or version their names) to roll it.
    for (let step = 1; step <= MAX_RETRY_STEP; step += 1) {
      await channel.assertQueue(retryQueueName(deliveryChannel, step), {
        durable: true,
        arguments: {
          'x-message-ttl': backoffFor(step),
          'x-dead-letter-exchange': DELIVERY_EXCHANGE,
          'x-dead-letter-routing-key': deliveryRoutingKey(deliveryChannel),
        },
      });
    }
  }
}
