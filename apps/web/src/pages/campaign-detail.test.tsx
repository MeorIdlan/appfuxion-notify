import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignDetailPage } from './campaign-detail';
import type { CampaignDetails } from '@/lib/campaign';
import { TENANT_STORAGE_KEY, TenantProvider } from '@/lib/tenant';

const CAMPAIGN_ID = '0f3a41de-0000-4000-8000-000000000001';

function details(overrides: Partial<CampaignDetails['metrics']> = {}): CampaignDetails {
  return {
    campaign: {
      id: CAMPAIGN_ID,
      tenantId: '008c405f-c513-45c7-aba4-3443a8bb5a3a',
      name: 'December restock',
      channel: 'EMAIL',
      template: 'Hi',
      scheduleTime: null,
      transactional: false,
      status: 'FAILED',
      totalRecipients: 50240,
      sentCount: 48888,
      failedCount: 1352,
      createdAt: '2026-12-08T10:58:00.000Z',
    },
    metrics: {
      deliveryRate: 0.973,
      throughputPerMinute: 1148,
      retryQueueSize: 212,
      statusCounts: {
        PENDING: 212,
        PROCESSING: 0,
        SENT: 48888,
        FAILED: 1139,
        SKIPPED: 0,
        DELAYED: 0,
        DISCARDED: 0,
      },
      errorBreakdown: [
        { reason: 'Provider timeout', count: 412 },
        { reason: 'Recipient address rejected', count: 288 },
      ],
      estimatedFinishAt: null,
      ...overrides,
    },
  };
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: 0 } },
  });

  return render(
    <QueryClientProvider client={client}>
      <TenantProvider>
        <MemoryRouter initialEntries={[`/campaigns/${CAMPAIGN_ID}`]}>
          <Routes>
            <Route path="/campaigns/:id" element={<CampaignDetailPage />} />
          </Routes>
        </MemoryRouter>
      </TenantProvider>
    </QueryClientProvider>,
  );
}

function mockApi(handlers: {
  detail?: () => CampaignDetails | { status: number; message: string } | 'error';
  retry?: () => { requeued: number; status: string; campaignId: string };
}) {
  const fetchMock = vi.fn((_input: string, init?: RequestInit) => {
    const isRetry = String(init?.method ?? 'GET') === 'POST';

    if (isRetry) {
      return Promise.resolve({
        ok: true,
        status: 202,
        json: () =>
          Promise.resolve(
            handlers.retry?.() ?? { requeued: 0, status: 'RUNNING', campaignId: CAMPAIGN_ID },
          ),
      });
    }

    const result = handlers.detail?.() ?? details();

    if (result === 'error') {
      return Promise.resolve({
        ok: false,
        status: 500,
        json: () => Promise.resolve({ message: 'the API answered 500' }),
      });
    }

    if ('status' in result) {
      return Promise.resolve({
        ok: false,
        status: result.status,
        json: () => Promise.resolve({ message: result.message }),
      });
    }

    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(result) });
  });

  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('CampaignDetailPage', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem(TENANT_STORAGE_KEY, 'northwind-retail');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the campaign header and the four FR-5 metrics', async () => {
    mockApi({});
    renderPage();

    expect(
      await screen.findByRole('heading', { name: 'December restock', level: 1 }),
    ).toBeInTheDocument();
    expect(screen.getAllByText('Failed').length).toBeGreaterThan(0);
    expect(screen.getByText('Email')).toBeInTheDocument();
    expect(screen.getByText('northwind-retail')).toBeInTheDocument();
    expect(screen.getByText('0f3a41de')).toBeInTheDocument();
    expect(screen.getAllByText('97.3%').length).toBeGreaterThan(0);
    expect(screen.getByText('1,148/min')).toBeInTheDocument();
    expect(screen.getAllByText('1,139').length).toBeGreaterThan(0);
    expect(screen.getAllByText('212').length).toBeGreaterThan(0);
  });

  it('states the finish estimate only while there is work left to send', async () => {
    mockApi({ detail: () => details({ estimatedFinishAt: '2026-12-18T09:12:00.000Z' }) });
    renderPage();

    await screen.findByRole('heading', { name: 'December restock', level: 1 });

    expect(screen.getByText(/estimated finish/i)).toBeInTheDocument();
    expect(screen.getByText(/if it has the channel to itself/i)).toBeInTheDocument();
  });

  it('breaks the notification statuses and the failures down', async () => {
    mockApi({});
    renderPage();

    await screen.findByRole('heading', { name: 'December restock', level: 1 });

    expect(screen.getByText('Sent')).toBeInTheDocument();
    expect(screen.getByText('48,888')).toBeInTheDocument();
    expect(screen.getByText('Pending')).toBeInTheDocument();
    expect(screen.getByText('Provider timeout')).toBeInTheDocument();
    expect(screen.getByText('412')).toBeInTheDocument();
    expect(screen.getByText('58.9%')).toBeInTheDocument();
  });

  it('labels the throughput chart as observed on this screen', async () => {
    mockApi({});
    renderPage();

    await screen.findByRole('heading', { name: 'December restock', level: 1 });

    const chart = screen.getByRole('img', { name: /throughput per minute/i });
    expect(chart).toBeInTheDocument();
    expect(screen.getByText(/one sample so far/i)).toBeInTheDocument();
  });

  it('requeues the failures and reports how many', async () => {
    const fetchMock = mockApi({
      detail: () => details({ retryQueueSize: 212 }),
      retry: () => ({ requeued: 1139, status: 'RUNNING', campaignId: CAMPAIGN_ID }),
    });
    renderPage();

    await screen.findByRole('heading', { name: 'December restock', level: 1 });
    fireEvent.click(screen.getByRole('button', { name: /retry failures/i }));

    expect(await screen.findByText('1,139 deliveries requeued')).toBeInTheDocument();

    await waitFor(() => {
      const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
      expect(posts).toHaveLength(1);
      expect(String(posts[0]?.[0])).toBe(`/api/campaigns/${CAMPAIGN_ID}/retry-failures`);
    });
  });

  it('disables the retry action when nothing failed', async () => {
    mockApi({
      detail: () =>
        details({
          statusCounts: {
            PENDING: 0,
            PROCESSING: 0,
            SENT: 50240,
            FAILED: 0,
            SKIPPED: 0,
            DELAYED: 0,
            DISCARDED: 0,
          },
        }),
    });
    renderPage();

    await screen.findByRole('heading', { name: 'December restock', level: 1 });

    expect(screen.getByRole('button', { name: /retry failures/i })).toBeDisabled();
  });

  it('explains a campaign that does not belong to this tenant', async () => {
    mockApi({ detail: () => ({ status: 404, message: 'tenant northwind-retail not found' }) });
    renderPage();

    expect(await screen.findByText('Campaign not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /campaigns/i })).toBeInTheDocument();
  });

  it('shows a failure with a retry that works', async () => {
    let attempt = 0;
    mockApi({
      detail: () => {
        attempt += 1;
        return attempt === 1 ? 'error' : details();
      },
    });
    renderPage();

    expect(await screen.findByText(/could not be loaded/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));

    expect(
      await screen.findByRole('heading', { name: 'December restock', level: 1 }),
    ).toBeInTheDocument();
  });

  it('asks for a tenant instead of loading an unscoped campaign', async () => {
    window.localStorage.clear();
    const fetchMock = mockApi({});
    renderPage();

    expect(await screen.findByText('Set a tenant first')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
