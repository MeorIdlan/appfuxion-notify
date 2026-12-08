import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';
import { THEME_STORAGE_KEY } from './hooks/useTheme';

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
    render(<App />);

    expect(await screen.findByText('Reachable')).toBeInTheDocument();
    expect(screen.getByText(/Uptime 1m 5s/)).toBeInTheDocument();
  });

  it('shows an error state when the API is unreachable', async () => {
    mockHealth('error');
    render(<App />);

    expect(await screen.findByText('Unreachable')).toBeInTheDocument();
    expect(screen.getByText(/connection refused/)).toBeInTheDocument();
  });

  it('rechecks the API when the check button is pressed', async () => {
    const fetchMock = mockHealth('error');
    render(<App />);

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
    render(<App />);

    fireEvent.change(screen.getByLabelText('Theme'), { target: { value: 'dark' } });

    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    fireEvent.change(screen.getByLabelText('Theme'), { target: { value: 'system' } });

    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
  });

  it('lists every channel the platform supports', () => {
    mockHealth('ok');
    render(<App />);

    for (const label of ['Email', 'SMS', 'Push']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });
});
