import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import type { Response } from 'express';

import { PrismaService } from '../database/prisma.service.js';

export interface HealthResponse {
  status: 'ok';
  service: string;
  uptimeSeconds: number;
}

export interface ReadinessResponse {
  status: 'ready' | 'unavailable';
  database: 'up' | 'down';
}

@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  check(): HealthResponse {
    return {
      status: 'ok',
      service: 'appfuxion-notify-api',
      uptimeSeconds: Math.floor(process.uptime()),
    };
  }

  @Get('ready')
  async ready(@Res({ passthrough: true }) response: Response): Promise<ReadinessResponse> {
    const databaseUp = await this.prisma.isReady();
    response.status(databaseUp ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return {
      status: databaseUp ? 'ready' : 'unavailable',
      database: databaseUp ? 'up' : 'down',
    };
  }
}
