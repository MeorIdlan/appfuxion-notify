import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Server } from 'node:http';

import { AppModule } from './app.module.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);

  app.enableCors({
    origin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',
    credentials: true,
  });
  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 3000);
  const server = (await app.listen(port, '0.0.0.0')) as Server;
  // A CSV upload is a long-lived stream: a two-million-recipient file ingests in ~15 minutes,
  // and Node's default 5-minute `requestTimeout` would cut the request off before the last row
  // lands. The upload's own size limit and nginx's body timeout bound it instead.
  server.requestTimeout = 0;
  Logger.log(`API listening on http://localhost:${port}`, 'Bootstrap');
}

await bootstrap();
