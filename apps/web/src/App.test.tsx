import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';

import { App } from './App';
import { THEME_STORAGE_KEY } from './hooks/useTheme';
import { createQueryClient } from './lib/query';
import { TENANT_STORAGE_KEY, TenantProvider } from './lib/tenant';

function renderApp(path = '/') {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <TenantProvider>
        <MemoryRouter initialEntries={[path]}>
          <App />
        </MemoryRouter>
      </TenantProvider>
    </QueryClientProvider>,
  );
}

function mockHealth(status: 'ok' | 'error') {
  const fetchMock = vi.fn();
  if (status === 'ok') {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ status: 'ok', uptimeSeconds: 65 }),
    });
  } else {
    fetchMock.mockRejectedValue(new Error('connection refused'));
  }
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('App shell', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the healthy API state with its uptime', async () => {
    mockHealth('ok');
    renderApp();

    expect(await screen.findByText('Reachable')).toBeInTheDocument();
    expect(screen.getByText(/Uptime 1m 5s/)).toBeInTheDocument();
  });

  it('shows an error state when the API is unreachable', async () => {
    mockHealth('error');
    renderApp();

    expect(await screen.findByText('Unreachable')).toBeInTheDocument();
    expect(screen.getByText(/connection refused/)).toBeInTheDocument();
  });

  it('rechecks the API when the check button is pressed', async () => {
    const fetchMock = mockHealth('error');
    renderApp();

    await screen.findByText('Unreachable');

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ status: 'ok', uptimeSeconds: 3 }),
    });

    fireEvent.click(screen.getByRole('button', { name: /check again/i }));

    expect(await screen.findByText('Reachable')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('switches themes and remembers the choice', () => {
    mockHealth('ok');
    renderApp();

    fireEvent.change(screen.getByLabelText('Theme'), { target: { value: 'dark' } });

    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    fireEvent.change(screen.getByLabelText('Theme'), { target: { value: 'system' } });

    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
  });

  it('lists every channel the platform supports', () => {
    mockHealth('ok');
    renderApp();

    for (const label of ['Email', 'SMS', 'Push']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });

  it('keeps the tenant in one place and remembers it', () => {
    mockHealth('ok');
    renderApp();

    const field = screen.getByLabelText('Tenant');
    fireEvent.change(field, { target: { value: 'northwind-retail' } });

    expect(window.localStorage.getItem(TENANT_STORAGE_KEY)).toBe('northwind-retail');
  });

  it('opens the new campaign form from the overview action', async () => {
    mockHealth('ok');
    renderApp();

    const main = screen.getByRole('main');
    fireEvent.click(await within(main).findByRole('link', { name: /new campaign/i }));

    expect(
      await screen.findByRole('heading', { name: 'New campaign', level: 1 }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Campaign name')).toBeInTheDocument();
  });

  it('renders a not-found page for an unknown address', () => {
    mockHealth('ok');
    renderApp('/nowhere');

    expect(screen.getByRole('heading', { name: /does not exist/i })).toBeInTheDocument();
  });
});
