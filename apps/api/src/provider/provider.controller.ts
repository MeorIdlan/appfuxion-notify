import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { isChannel, type Channel } from '@appfuxion/shared';

import { parseProviderSendRequest } from './provider-request.js';
import { ProviderRejection, SimulatedProvider } from './simulated-provider.js';

/**
 * The provider API the worker calls (FR-11). It exists so the delivery path crosses a real
 * network boundary and therefore exercises timeouts, retries, breakers and quota the way
 * a real SES or Twilio adapter would. Nothing here sends anything: every call is recorded
 * in `provider_messages`.
 */
@Controller('provider')
export class ProviderController {
  constructor(private readonly provider: SimulatedProvider) {}

  @Post(':channel/send')
  @HttpCode(HttpStatus.ACCEPTED)
  async send(
    @Param('channel') channel: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Headers('x-correlation-id') correlationId?: string,
  ): Promise<{ messageId: string; provider: string; status: 'ACCEPTED'; duplicate: boolean }> {
    const request = parseProviderSendRequest(body, idempotencyKey, correlationId);

    try {
      const acceptance = await this.provider.send(resolveChannel(channel), request);

      return {
        messageId: acceptance.messageId,
        provider: acceptance.provider,
        status: 'ACCEPTED',
        duplicate: acceptance.duplicate,
      };
    } catch (error) {
      if (error instanceof ProviderRejection) {
        if (error.retryAfterSeconds > 0) {
          response.setHeader('retry-after', String(error.retryAfterSeconds));
        }

        throw new HttpException({ error: error.message }, error.status);
      }

      throw error;
    }
  }
}

function resolveChannel(value: string): Channel {
  const upper = value.trim().toUpperCase();

  if (!isChannel(upper)) {
    throw new HttpException({ error: `unknown channel ${value}` }, HttpStatus.BAD_REQUEST);
  }

  return upper;
}
