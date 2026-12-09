import { Inject, Injectable } from '@nestjs/common';

import { DELIVERY_CONFIG, type DeliveryConfig } from '../delivery.config.js';
import {
  ProviderClient,
  ProviderError,
  type ProviderRequest,
  type ProviderResult,
} from '../application/ports.js';

interface ProviderResponse {
  messageId?: string;
  provider?: string;
  status?: string;
  duplicate?: boolean;
}

/**
 * Calls the simulated provider over HTTP (FR-11), exactly as a real adapter calls SES or
 * Twilio, so the timeout, the retry decision and the breaker (FR-22) see a real network
 * boundary instead of an in-process shortcut.
 */
@Injectable()
export class HttpProviderClient extends ProviderClient {
  constructor(@Inject(DELIVERY_CONFIG) private readonly config: DeliveryConfig) {
    super();
  }

  override async send(request: ProviderRequest): Promise<ProviderResult> {
    const provider = request.channel.toLowerCase();
    const url = `${this.config.providerBaseUrl}/provider/${provider}/send`;

    let response: Response;

    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': request.idempotencyKey,
          ...(request.correlationId === null ? {} : { 'x-correlation-id': request.correlationId }),
        },
        body: JSON.stringify({
          tenantId: request.tenantId,
          campaignId: request.campaignId,
          jobId: request.jobId,
          attempt: request.attempt,
          idempotencyKey: request.idempotencyKey,
          recipient: request.recipient,
          subject: request.subject,
          body: request.body,
        }),
        signal: AbortSignal.timeout(this.config.providerTimeoutMs),
      });
    } catch (error) {
      throw new ProviderError(`provider unreachable: ${describe(error)}`, true, provider);
    }

    if (!response.ok) {
      // 429 and 5xx are worth another try; a 4xx refusal (bad address, suppressed) is not.
      const retryable = response.status === 429 || response.status >= 500;

      throw new ProviderError(`provider responded ${response.status}`, retryable, provider);
    }

    const body = (await response.json().catch(() => ({}))) as ProviderResponse;

    if (typeof body.messageId !== 'string' || body.messageId.length === 0) {
      throw new ProviderError('provider response had no messageId', false, provider);
    }

    return {
      messageId: body.messageId,
      provider: body.provider ?? provider,
      acceptedAt: new Date(),
      duplicate: body.duplicate === true,
    };
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
