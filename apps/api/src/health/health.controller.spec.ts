import type { Response } from 'express';

import type { PrismaService } from '../database/prisma.service.js';
import { HealthController } from './health.controller.js';

function responseMock(): { response: Response; state: { statusCode: number } } {
  const state = { statusCode: 0 };
  const response = {
    status: (code: number) => {
      state.statusCode = code;
      return response;
    },
  } as unknown as Response;

  return { response, state };
}

describe('HealthController', () => {
  const prisma = { isReady: () => Promise.resolve(true) } as unknown as PrismaService;
  const controller = new HealthController(prisma);

  it('reports the service as healthy with its uptime', () => {
    const response = controller.check();

    expect(response.status).toBe('ok');
    expect(response.service).toBe('appfuxion-notify-api');
    expect(response.uptimeSeconds).toBeGreaterThanOrEqual(0);
  });

  it('is ready with a 200 when the database answers', async () => {
    const { response, state } = responseMock();

    await expect(controller.ready(response)).resolves.toEqual({
      status: 'ready',
      database: 'up',
    });
    expect(state.statusCode).toBe(200);
  });

  it('is unavailable with a 503 when the database does not answer', async () => {
    const failing = {
      isReady: () => Promise.resolve(false),
    } as unknown as PrismaService;
    const { response, state } = responseMock();

    await expect(new HealthController(failing).ready(response)).resolves.toEqual({
      status: 'unavailable',
      database: 'down',
    });
    expect(state.statusCode).toBe(503);
  });
});
