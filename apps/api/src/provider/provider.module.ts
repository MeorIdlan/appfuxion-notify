import { Module } from '@nestjs/common';

import { ProviderController } from './provider.controller.js';
import { PROVIDER_CONFIG, providerConfig, type ProviderConfig } from './provider.config.js';
import { SimulatedProvider } from './simulated-provider.js';

/**
 * The three simulated providers. One service, one quota per channel: the behaviour is the
 * same for email, SMS and push, and the channel only decides which address is used.
 */
@Module({
  controllers: [ProviderController],
  providers: [
    { provide: PROVIDER_CONFIG, useFactory: (): ProviderConfig => providerConfig() },
    SimulatedProvider,
  ],
})
export class ProviderModule {}
