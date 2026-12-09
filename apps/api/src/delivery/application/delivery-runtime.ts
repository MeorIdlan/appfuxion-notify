import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';

import { logEvent } from '../../observability/structured-log.js';
import { DeliveryFeeder } from './delivery-feeder.js';
import { DeliveryWorker } from './delivery-worker.js';
import {
  DeliveryConsumer,
  DeliveryQueue,
  DeliveryStore,
  ProviderClient,
  RateLimiter,
} from './ports.js';
import { DELIVERY_CONFIG, type DeliveryConfig } from '../delivery.config.js';

/**
 * Starts the delivery runtime (FR-13). It is opt-in: the API serves HTTP with or without a
 * broker, and `DELIVERY_WORKER_ENABLED=true` turns this process into a delivery node too.
 * A separate worker deployment only has to set that flag and skip the HTTP port.
 */
@Injectable()
export class DeliveryRuntime implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DeliveryRuntime.name);
  private readonly feeder: DeliveryFeeder;
  private readonly worker: DeliveryWorker;

  constructor(
    store: DeliveryStore,
    queue: DeliveryQueue,
    consumer: DeliveryConsumer,
    provider: ProviderClient,
    limiter: RateLimiter,
    @Inject(DELIVERY_CONFIG) private readonly config: DeliveryConfig,
  ) {
    this.feeder = new DeliveryFeeder(store, queue, config);
    this.worker = new DeliveryWorker(store, consumer, provider, queue, limiter);
  }

  onApplicationBootstrap(): void {
    if (!this.config.enabled) {
      logEvent(this.logger, 'delivery.runtime.disabled', { status: 'IDLE' });
      return;
    }

    this.feeder.start();
    this.worker.start();
    logEvent(this.logger, 'delivery.runtime.started', {
      status: 'RUNNING',
      feedBatchSize: this.config.feedBatchSize,
      prefetch: this.config.prefetch,
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.feeder.stop();
  }
}
