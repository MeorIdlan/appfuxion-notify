import { Module } from '@nestjs/common';

import { ChannelsModule } from './channels/channels.module.js';
import { HealthModule } from './health/health.module.js';

@Module({
  imports: [HealthModule, ChannelsModule],
})
export class AppModule {}
