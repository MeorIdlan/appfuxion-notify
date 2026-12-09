import { Module } from '@nestjs/common';

import { DeliveryRuntime } from './application/delivery-runtime.js';
import { RulesModule } from '../rules/rules.module.js';
import {
  DeliveryConsumer,
  DeliveryQueue,
  DeliveryStore,
  ProviderClient,
  RateLimiter,
} from './application/ports.js';
import { DELIVERY_CONFIG, deliveryConfig, type DeliveryConfig } from './delivery.config.js';
import { HttpProviderClient } from './infrastructure/http-provider.client.js';
import { PrismaDeliveryStore } from './infrastructure/prisma-delivery.store.js';
import { RabbitDeliveryConsumer } from './infrastructure/rabbit/rabbit-delivery.consumer.js';
import { RabbitDeliveryQueue } from './infrastructure/rabbit/rabbit-delivery.queue.js';
import { RedisRateLimiter } from './infrastructure/redis/redis-rate-limiter.js';
import { EventPublisher, OutboxStore } from '../outbox/outbox.ports.js';
import { PrismaOutboxStore } from '../outbox/prisma-outbox.store.js';
import { RabbitEventPublisher } from '../outbox/rabbit-event.publisher.js';

/**
 * The delivery bounded context's wiring. Adapters are bound to ports, so the worker, the
 * feeder and the outbox relay do not know they talk to RabbitMQ, Redis and Postgres, and a
 * test can swap any of them.
 */
@Module({
  imports: [RulesModule],
  providers: [
    { provide: DELIVERY_CONFIG, useFactory: (): DeliveryConfig => deliveryConfig() },
    { provide: DeliveryStore, useClass: PrismaDeliveryStore },
    { provide: DeliveryQueue, useClass: RabbitDeliveryQueue },
    { provide: DeliveryConsumer, useClass: RabbitDeliveryConsumer },
    { provide: ProviderClient, useClass: HttpProviderClient },
    { provide: RateLimiter, useClass: RedisRateLimiter },
    { provide: OutboxStore, useClass: PrismaOutboxStore },
    { provide: EventPublisher, useClass: RabbitEventPublisher },
    DeliveryRuntime,
  ],
  exports: [DELIVERY_CONFIG, ProviderClient],
})
export class DeliveryModule {}
