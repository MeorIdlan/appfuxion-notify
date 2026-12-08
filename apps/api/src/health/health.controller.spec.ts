import { HealthController } from './health.controller.js';

describe('HealthController', () => {
  it('reports the service as healthy with its uptime', () => {
    const response = new HealthController().check();

    expect(response.status).toBe('ok');
    expect(response.service).toBe('appfuxion-notify-api');
    expect(response.uptimeSeconds).toBeGreaterThanOrEqual(0);
  });
});
