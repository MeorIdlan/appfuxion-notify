import type { Channel as AmqpChannel } from 'amqplib';
import { describe, expect, it } from 'vitest';

import {
  DELIVERY_DEAD_LETTER_EXCHANGE,
  DELIVERY_QUEUE_VERSION,
  MAX_RETRY_STEP,
  assertDeliveryTopology,
  deliveryQueueName,
  retryQueueName,
} from './rabbit-topology.js';

interface DeclaredQueue {
  name: string;
  options: { durable?: boolean; arguments?: Record<string, unknown> } | undefined;
}

function recordingChannel(): { channel: AmqpChannel; queues: DeclaredQueue[] } {
  const queues: DeclaredQueue[] = [];
  const channel = {
    assertExchange: () => Promise.resolve({}),
    assertQueue: (name: string, options?: DeclaredQueue['options']) => {
      queues.push({ name, options });
      return Promise.resolve({});
    },
    bindQueue: () => Promise.resolve({}),
  } as unknown as AmqpChannel;

  return { channel, queues };
}

describe('delivery topology', () => {
  it('bounds every channel queue and dead-letters the overflow', async () => {
    const { channel, queues } = recordingChannel();

    await assertDeliveryTopology(channel, 12_345);

    for (const name of ['EMAIL', 'SMS', 'PUSH'] as const) {
      const declared = queues.find((entry) => entry.name === deliveryQueueName(name));

      expect(declared?.options?.arguments).toMatchObject({
        'x-queue-type': 'quorum',
        'x-max-length': 12_345,
        'x-overflow': 'reject-publish-dlx',
        'x-dead-letter-exchange': DELIVERY_DEAD_LETTER_EXCHANGE,
      });
    }
  });

  it('leaves the retry lane unbounded: it holds a backoff, not a backlog', async () => {
    const { channel, queues } = recordingChannel();

    await assertDeliveryTopology(channel, 12_345);

    const retry = queues.find((entry) => entry.name === retryQueueName('EMAIL', MAX_RETRY_STEP));

    expect(retry?.options?.arguments).not.toHaveProperty('x-max-length');
    expect(retry?.options?.arguments).toHaveProperty('x-message-ttl');
  });

  it('versions the queue names, because the arguments cannot be changed in place', () => {
    expect(deliveryQueueName('EMAIL')).toBe(`delivery.email.${DELIVERY_QUEUE_VERSION}`);
    expect(deliveryQueueName('EMAIL')).not.toBe('delivery.email');
  });
});
