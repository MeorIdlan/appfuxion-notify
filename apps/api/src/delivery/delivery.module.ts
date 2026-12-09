import { Module } from '@nestjs/common';

import { DeliveryRuntime } from './application/delivery-runtime.js';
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

/**
 * The delivery bounded context's wiring. Adapters are bound to ports, so the worker and
 * the feeder do not know they talk to RabbitMQ, Redis and Postgres, and a test can swap
 * any of them.
 */
@Module({
  providers: [
    { provide: DELIVERY_CONFIG, useFactory: (): DeliveryConfig => deliveryConfig() },
    { provide: DeliveryStore, useClass: PrismaDeliveryStore },
    { provide: DeliveryQueue, useClass: RabbitDeliveryQueue },
    { provide: DeliveryConsumer, useClass: RabbitDeliveryConsumer },
    { provide: ProviderClient, useClass: HttpProviderClient },
    { provide: RateLimiter, useClass: RedisRateLimiter },
    DeliveryRuntime,
  ],
  exports: [DELIVERY_CONFIG, ProviderClient],
})
export class DeliveryModule {}
