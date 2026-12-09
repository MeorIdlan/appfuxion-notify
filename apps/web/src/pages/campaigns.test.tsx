import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignsPage } from './campaigns';
import type { Campaign, CampaignPage } from '@/lib/campaign';
import { TENANT_STORAGE_KEY, TenantProvider } from '@/lib/tenant';

function campaign(overrides: Partial<Campaign> = {}): Campaign {
  return {
    id: '1f928a26-4e79-4d6b-9b4f-a6e8ec42b4b6',
    tenantId: '008c405f-c513-45c7-aba4-3443a8bb5a3a',
    name: 'December restock',
    channel: 'EMAIL',
    template: 'Hi',
    scheduleTime: null,
    transactional: false,
    status: 'RUNNING',
    totalRecipients: 12480,
    sentCount: 4888,
    failedCount: 3,
    createdAt: '2026-12-08T10:58:00.000Z',
    ...overrides,
  };
}

function page(data: Campaign[], overrides: Partial<CampaignPage> = {}): CampaignPage {
  return {
    data,
    page: 1,
    pageSize: 20,
    total: data.length,
    totalPages: 1,
    ...overrides,
  };
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: 0 } },
  });

  return render(
    <QueryClientProvider client={client}>
      <TenantProvider>
        <MemoryRouter initialEntries={['/campaigns']}>
          <CampaignsPage />
        </MemoryRouter>
      </TenantProvider>
    </QueryClientProvider>,
  );
}

function mockList(handler: (url: string) => CampaignPage | 'error') {
  const fetchMock = vi.fn((input: string) => {
    const url = input;
    const result = handler(url);

    if (result === 'error') {
      return Promise.resolve({
        ok: false,
        status: 500,
        json: () => Promise.resolve({ message: 'the API answered 500' }),
      });
    }

    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(result) });
  });

  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function lastUrl(fetchMock: ReturnType<typeof mockList>): URL {
  const calls = fetchMock.mock.calls;

  return new URL(calls[calls.length - 1]?.[0] ?? '', 'http://localhost');
}

describe('CampaignsPage', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem(TENANT_STORAGE_KEY, 'northwind-retail');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows every FR-3 column with the campaign values', async () => {
    mockList(() => page([campaign()]));
    renderPage();

    for (const column of [
      'Campaign',
      'Tenant',
      'Channel',
      'Recipients',
      'Sent',
      'Failed',
      'Status',
      'Created',
    ]) {
      expect(await screen.findByRole('columnheader', { name: column })).toBeInTheDocument();
    }

    const row = (await screen.findByRole('link', { name: 'December restock' })).closest('tr');
    expect(row).not.toBeNull();
    const cells = within(row as HTMLElement).getAllByRole('cell');

    expect(cells[0]).toHaveTextContent('1f928a26');
    expect(cells[1]).toHaveTextContent('northwind-retail');
    expect(cells[2]).toHaveTextContent('Email');
    expect(cells[3]).toHaveTextContent('12,480');
    expect(cells[4]).toHaveTextContent('4,888');
    expect(cells[5]).toHaveTextContent('3');
    expect(cells[6]).toHaveTextContent('Running');
    expect(cells[7]).toHaveTextContent(/Dec 8/);
  });

  it('searches through the API after the typing pause', async () => {
    const fetchMock = mockList(() => page([campaign()]));
    renderPage();

    await screen.findByRole('link', { name: 'December restock' });
    fireEvent.change(screen.getByLabelText('Search campaigns'), {
      target: { value: 'password' },
    });

    await waitFor(() => {
      expect(lastUrl(fetchMock).searchParams.get('search')).toBe('password');
    });

    const withSearch = fetchMock.mock.calls.filter((call) => call[0].includes('search=password'));
    expect(withSearch).toHaveLength(1);
  });

  it('filters by status and channel and clears them', async () => {
    const fetchMock = mockList(() => page([campaign()]));
    renderPage();

    await screen.findByRole('link', { name: 'December restock' });

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'FAILED' } });
    await waitFor(() => {
      expect(lastUrl(fetchMock).searchParams.get('status')).toBe('FAILED');
    });

    fireEvent.change(screen.getByLabelText('Channel'), { target: { value: 'SMS' } });
    await waitFor(() => {
      expect(lastUrl(fetchMock).searchParams.get('channel')).toBe('SMS');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => {
      const url = lastUrl(fetchMock);
      expect(url.searchParams.get('status')).toBeNull();
      expect(url.searchParams.get('channel')).toBeNull();
    });
  });

  it('states the visible range and pages through the list', async () => {
    const fetchMock = mockList((url) =>
      new URL(url, 'http://localhost').searchParams.get('page') === '2'
        ? page([campaign({ id: 'bbbbbbbb-0000-0000-0000-000000000000', name: 'Black Friday' })], {
            page: 2,
            total: 45,
            totalPages: 3,
          })
        : page(
            Array.from({ length: 20 }, (_, index) =>
              campaign({ id: `0000000${String(index)}-aaaa`, name: `Campaign ${String(index)}` }),
            ),
            { total: 45, totalPages: 3 },
          ),
    );

    renderPage();

    expect(await screen.findByText('1–20 of 45')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /previous/i })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /next/i }));

    expect(await screen.findByText('21–40 of 45')).toBeInTheDocument();
    expect(lastUrl(fetchMock).searchParams.get('page')).toBe('2');
  });

  it('shows an empty state when the tenant has no campaigns', async () => {
    mockList(() => page([]));
    renderPage();

    expect(await screen.findByText('No campaigns yet')).toBeInTheDocument();
    expect(screen.queryByText(/of \d+$/)).not.toBeInTheDocument();
  });

  it('distinguishes an empty result from an empty tenant', async () => {
    mockList(() => page([]));
    renderPage();

    await screen.findByText('No campaigns yet');
    fireEvent.change(screen.getByLabelText('Search campaigns'), {
      target: { value: 'nothing matches this' },
    });

    expect(await screen.findByText('No campaigns match these filters')).toBeInTheDocument();
  });

  it('shows the failure and retries on demand', async () => {
    let attempt = 0;
    const fetchMock = mockList(() => {
      attempt += 1;
      return attempt === 1 ? 'error' : page([campaign()]);
    });

    renderPage();

    expect(await screen.findByText(/could not be loaded/i)).toBeInTheDocument();
    expect(screen.getByText('the API answered 500')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /try again/i }));

    expect(await screen.findByRole('link', { name: 'December restock' })).toBeInTheDocument();
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
  });

  it('asks for a tenant instead of requesting an unscoped list', async () => {
    window.localStorage.clear();
    const fetchMock = mockList(() => page([campaign()]));
    renderPage();

    expect(await screen.findByText('Set a tenant first')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
