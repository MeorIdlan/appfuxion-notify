import { Module } from '@nestjs/common';

import { ChannelsModule } from './channels/channels.module.js';
import { PrismaModule } from './database/prisma.module.js';
import { HealthModule } from './health/health.module.js';

@Module({
  imports: [PrismaModule, HealthModule, ChannelsModule],
})
export class AppModule {}
