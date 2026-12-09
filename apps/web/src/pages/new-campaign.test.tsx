import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NewCampaignPage } from './new-campaign';
import { createQueryClient } from '@/lib/query';
import { TENANT_STORAGE_KEY, TenantProvider } from '@/lib/tenant';

const VALID_CSV = [
  'recipientId,email,phone',
  'rcp_1,ada@northwind.test,+65 9123 4471',
  'rcp_2,grace@northwind.test,+65 8840 2210',
].join('\n');

function renderPage() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <TenantProvider>
        <MemoryRouter initialEntries={['/campaigns/new']}>
          <NewCampaignPage />
        </MemoryRouter>
      </TenantProvider>
    </QueryClientProvider>,
  );
}

function attachCsv(content: string, name = 'recipients.csv') {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File([content], name, { type: 'text/csv' });

  fireEvent.change(input, { target: { files: [file] } });
}

function fillForm() {
  fireEvent.change(screen.getByLabelText('Campaign name'), {
    target: { value: 'December restock' },
  });
  fireEvent.change(screen.getByLabelText('Message template'), {
    target: { value: 'Hi {{firstName}}, back in stock.' },
  });
}

describe('NewCampaignPage', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem(TENANT_STORAGE_KEY, 'northwind-retail');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps submit disabled until the form has a name, a template and a valid file', async () => {
    renderPage();

    const submit = screen.getByRole('button', { name: /create campaign/i });
    expect(submit).toBeDisabled();

    fillForm();
    expect(submit).toBeDisabled();

    attachCsv(VALID_CSV);

    await screen.findByText(/rows ready/);
    await waitFor(() => {
      expect(submit).toBeEnabled();
    });
  });

  it('blocks the upload when a row is rejected and names the line', async () => {
    renderPage();
    fillForm();
    attachCsv('recipientId,email,phone\nrcp_1,,\n');

    const alert = await screen.findByText(/row rejected/i);
    expect(alert).toBeInTheDocument();
    expect(screen.getByText(/line 2/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /create campaign/i })).toBeDisabled();
  });

  it('sends the metadata parts before the file and confirms the campaign', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 202,
      json: () =>
        Promise.resolve({
          id: 'cmp_9f3a41',
          name: 'December restock',
          channel: 'EMAIL',
          status: 'SCHEDULED',
          totalRecipients: 2,
          scheduleTime: null,
        }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPage();
    fillForm();
    attachCsv(VALID_CSV);
    await screen.findByText(/rows ready/);

    fireEvent.click(screen.getByRole('button', { name: /create campaign/i }));

    expect(await screen.findByText(/queued for delivery/i)).toBeInTheDocument();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/campaigns');
    expect((init.headers as Record<string, string>)['x-tenant-id']).toBe('northwind-retail');

    const body = init.body as FormData;
    expect(Array.from(body.keys())).toEqual(['name', 'channel', 'template', 'file']);
    expect(body.get('name')).toBe('December restock');
    expect(body.get('channel')).toBe('EMAIL');
  });

  it('shows the API refusal without losing the form', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
        json: () => Promise.resolve({ message: 'tenant northwind-retail not found' }),
      }),
    );

    renderPage();
    fillForm();
    attachCsv(VALID_CSV);
    await screen.findByText(/rows ready/);

    fireEvent.click(screen.getByRole('button', { name: /create campaign/i }));

    expect(await screen.findByText(/campaign was not created/i)).toBeInTheDocument();
    expect(screen.getByText(/does not know the tenant/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /create campaign/i })).toBeInTheDocument();
  });
});
