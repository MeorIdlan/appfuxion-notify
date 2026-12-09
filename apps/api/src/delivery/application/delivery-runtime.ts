import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';

import { logEvent } from '../../observability/structured-log.js';
import type { NotificationRuleContext } from '../../rules/domain/contexts.js';
import { RuleEngine } from '../../rules/domain/rule.js';
import { NOTIFICATION_RULE_ENGINE } from '../../rules/rules.module.js';
import { ChannelCircuitBreaker } from './circuit-breaker.js';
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
import { EventPublisher, OutboxStore } from '../../outbox/outbox.ports.js';
import { OutboxRelay } from '../../outbox/outbox-relay.js';

/**
 * Starts the delivery runtime (FR-13, FR-20). It is opt-in: the API serves HTTP with or
 * without a broker, and `DELIVERY_WORKER_ENABLED=true` turns this process into a delivery
 * node too. A separate worker deployment only has to set that flag and skip the HTTP port.
 */
@Injectable()
export class DeliveryRuntime implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DeliveryRuntime.name);
  private readonly feeder: DeliveryFeeder;
  private readonly worker: DeliveryWorker;
  private readonly relay: OutboxRelay;

  constructor(
    store: DeliveryStore,
    queue: DeliveryQueue,
    consumer: DeliveryConsumer,
    provider: ProviderClient,
    limiter: RateLimiter,
    outbox: OutboxStore,
    publisher: EventPublisher,
    @Inject(NOTIFICATION_RULE_ENGINE) rules: RuleEngine<NotificationRuleContext>,
    @Inject(DELIVERY_CONFIG) private readonly config: DeliveryConfig,
  ) {
    this.feeder = new DeliveryFeeder(store, queue, config);
    this.worker = new DeliveryWorker(
      store,
      consumer,
      provider,
      queue,
      limiter,
      new ChannelCircuitBreaker({
        failureThreshold: config.breakerThreshold,
        openMs: config.breakerOpenMs,
      }),
      rules,
    );
    this.relay = new OutboxRelay(outbox, publisher, {
      batchSize: config.outboxBatchSize,
      intervalMs: config.outboxIntervalMs,
    });
  }

  onApplicationBootstrap(): void {
    if (!this.config.enabled) {
      logEvent(this.logger, 'delivery.runtime.disabled', { status: 'IDLE' });
      return;
    }

    this.feeder.start();
    this.worker.start();
    this.relay.start();
    logEvent(this.logger, 'delivery.runtime.started', {
      status: 'RUNNING',
      feedBatchSize: this.config.feedBatchSize,
      feedInstances: this.config.feedInstances,
      feedInstance: this.config.feedInstance,
      prefetch: this.config.prefetch,
      breakerThreshold: this.config.breakerThreshold,
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.feeder.stop();
    await this.relay.stop();
  }
}
