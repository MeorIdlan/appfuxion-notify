import { Module } from '@nestjs/common';

import { CampaignsModule } from './campaigns/api/campaigns.module.js';
import { ChannelsModule } from './channels/channels.module.js';
import { PrismaModule } from './database/prisma.module.js';
import { DeliveryModule } from './delivery/delivery.module.js';
import { HealthModule } from './health/health.module.js';
import { ProviderModule } from './provider/provider.module.js';

@Module({
  imports: [
    PrismaModule,
    HealthModule,
    ChannelsModule,
    CampaignsModule,
    DeliveryModule,
    ProviderModule,
  ],
})
export class AppModule {}
