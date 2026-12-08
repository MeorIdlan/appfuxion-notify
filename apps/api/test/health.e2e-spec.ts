import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { AppModule } from '../src/app.module.js';

describe('API (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /health returns ok', async () => {
    const response = await request(app.getHttpServer()).get('/health').expect(200);

    expect(response.body).toMatchObject({ status: 'ok', service: 'appfuxion-notify-api' });
  });

  it('GET /channels lists the three channels', async () => {
    const response = await request(app.getHttpServer()).get('/channels').expect(200);
    const body = response.body as { channels: { id: string }[] };

    expect(body.channels.map((channel) => channel.id)).toEqual(['EMAIL', 'SMS', 'PUSH']);
  });
});
