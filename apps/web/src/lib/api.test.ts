import { describe, expect, it, vi } from 'vitest';

import { ApiError, apiRequest } from './api';

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as Response;
}

describe('apiRequest', () => {
  it('sends the tenant header the API reads', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { data: [] }));
    vi.stubGlobal('fetch', fetchMock);

    await apiRequest('/campaigns', { tenantId: 'northwind-retail' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['x-tenant-id']).toBe('northwind-retail');
    vi.unstubAllGlobals();
  });

  it('serialises a JSON body and its content type', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { ok: true }));
    vi.stubGlobal('fetch', fetchMock);

    await apiRequest('/campaigns', {
      tenantId: 'acme-airlines',
      method: 'POST',
      body: { name: 'Restock' },
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.body).toBe('{"name":"Restock"}');
    expect((init.headers as Record<string, string>)['content-type']).toBe('application/json');
    vi.unstubAllGlobals();
  });

  it('leaves a FormData body to the browser so it can write the multipart boundary', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(202, { id: 'cmp_1' }));
    vi.stubGlobal('fetch', fetchMock);
    const form = new FormData();
    form.append('name', 'Restock');

    await apiRequest('/campaigns', {
      tenantId: 'acme-airlines',
      method: 'POST',
      body: form,
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.body).toBe(form);
    expect((init.headers as Record<string, string>)['content-type']).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it('turns an error body into an ApiError carrying the status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse(404, { message: 'tenant nope not found' })),
    );

    await expect(apiRequest('/campaigns', { tenantId: 'nope' })).rejects.toMatchObject({
      status: 404,
      message: 'tenant nope not found',
    });

    try {
      await apiRequest('/campaigns', { tenantId: 'nope' });
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).isUnknownTenant).toBe(true);
    }

    vi.unstubAllGlobals();
  });

  it('joins an array of validation messages', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse(400, { message: ['name is required', 'chart'] })),
    );

    await expect(apiRequest('/campaigns', { tenantId: 'acme-airlines' })).rejects.toThrow(
      'name is required; chart',
    );

    vi.unstubAllGlobals();
  });
});
