export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** A refused tenant is the one failure the operator can fix without leaving the screen. */
  get isUnknownTenant(): boolean {
    return this.status === 404 && /tenant/i.test(this.message);
  }
}

/**
 * The app's own API namespace. `/api` keeps the browser's routes and the API's routes apart:
 * `/campaigns` is a screen, `/api/campaigns` is a resource, so a deep link to a screen is
 * never proxied to the API.
 */
export const API_BASE = '/api';

export interface ApiRequestOptions {
  tenantId: string;
  method?: 'GET' | 'POST';
  body?: FormData | Record<string, unknown>;
  signal?: AbortSignal;
}

/**
 * One place that knows the tenant seam (FR-8): the API reads `x-tenant-id`, never a body or
 * a query, so every dashboard request carries it from the operator's own selection.
 */
export async function apiRequest<T>(path: string, options: ApiRequestOptions): Promise<T> {
  const headers: Record<string, string> = { 'x-tenant-id': options.tenantId };
  const isFormData = options.body !== undefined && options.body instanceof FormData;

  if (options.body !== undefined && !isFormData) {
    headers['content-type'] = 'application/json';
  }

  const response = await fetch(`${API_BASE}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body:
      options.body === undefined
        ? undefined
        : isFormData
          ? (options.body as FormData)
          : JSON.stringify(options.body),
    signal: options.signal,
  });

  if (!response.ok) {
    throw new ApiError(response.status, await readErrorMessage(response));
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { message?: unknown };

    if (Array.isArray(body.message)) {
      return body.message.join('; ');
    }

    if (typeof body.message === 'string' && body.message.length > 0) {
      return body.message;
    }
  } catch {
    // A non-JSON body (a proxy error page) still has to reach the operator as a sentence.
  }

  return `the API answered ${String(response.status)}`;
}
