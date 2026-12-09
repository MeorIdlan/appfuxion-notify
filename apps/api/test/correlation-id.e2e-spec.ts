import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';

let app: INestApplication<App>;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();

  app = moduleRef.createNestApplication();
  await app.init();
});

afterAll(async () => {
  await app.close();
});

describe('correlation id middleware', () => {
  it('generates one when the caller did not send one, and echoes it', async () => {
    const response = await request(app.getHttpServer()).get('/channels').expect(200);

    expect(response.headers['x-correlation-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("keeps the caller's id so the client can follow its own request", async () => {
    const response = await request(app.getHttpServer())
      .get('/channels')
      .set('x-correlation-id', 'corr-upload-42')
      .expect(200);

    expect(response.headers['x-correlation-id']).toBe('corr-upload-42');
  });

  it('answers an error with the same id', async () => {
    const response = await request(app.getHttpServer())
      .get('/campaigns')
      .set('x-correlation-id', 'corr-upload-43')
      .expect(400);

    expect(response.headers['x-correlation-id']).toBe('corr-upload-43');
  });
});
