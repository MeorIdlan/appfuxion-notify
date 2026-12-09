import { type ArgumentsHost, Catch, type ExceptionFilter, HttpStatus } from '@nestjs/common';
import type { Response } from 'express';

import { CampaignBacklogExceeded } from '../application/campaign-backlog-exceeded.js';
import { CampaignQuotaExceeded } from '../application/campaign-quota-exceeded.js';
import { DomainValidationError } from '../../shared/domain/errors.js';
import { CsvValidationError } from '../infrastructure/csv-recipient-parser.js';

interface ErrorBody {
  statusCode: number;
  error: string;
  message: string;
  details: Record<string, string | number>;
}

/**
 * One error shape for the API. A CSV problem names the file line and the field, so the
 * dashboard can point the tenant at the row that is wrong instead of "invalid upload".
 * A quota refusal is 402: the upload is well-formed, the tenant just cannot pay for it.
 * A backlog refusal is 429 with `Retry-After`: the work is fine, the platform is not willing to
 * promise to drain it yet (FR-33), and the header says when to come back.
 */
@Catch(DomainValidationError, CsvValidationError, CampaignQuotaExceeded, CampaignBacklogExceeded)
export class CampaignExceptionFilter implements ExceptionFilter<Error> {
  catch(exception: Error, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const status = statusFor(exception);

    if (exception instanceof CampaignBacklogExceeded) {
      response.setHeader('Retry-After', String(exception.retryAfterSeconds));
    }

    response.status(status).json(toBody(exception, status));
  }
}

function statusFor(exception: Error): number {
  if (exception instanceof CampaignQuotaExceeded) {
    return HttpStatus.PAYMENT_REQUIRED;
  }

  if (exception instanceof CampaignBacklogExceeded) {
    return HttpStatus.TOO_MANY_REQUESTS;
  }

  return HttpStatus.BAD_REQUEST;
}

function toBody(exception: Error, status: number): ErrorBody {
  if (exception instanceof CsvValidationError) {
    return {
      statusCode: status,
      error: 'Bad Request',
      message: `line ${exception.row}: ${exception.field} ${exception.reason}`,
      details: { row: exception.row, field: exception.field, reason: exception.reason },
    };
  }

  if (exception instanceof CampaignQuotaExceeded) {
    return {
      statusCode: status,
      error: 'Payment Required',
      message: exception.reason,
      details: { reason: exception.reason },
    };
  }

  if (exception instanceof CampaignBacklogExceeded) {
    return {
      statusCode: status,
      error: 'Too Many Requests',
      message: exception.message,
      details: {
        inFlight: exception.inFlight,
        maxInFlight: exception.maxInFlight,
        retryAfterSeconds: exception.retryAfterSeconds,
      },
    };
  }

  const validation = exception as DomainValidationError;

  return {
    statusCode: status,
    error: 'Bad Request',
    message: `${validation.field} ${validation.reason}`,
    details: { field: validation.field, reason: validation.reason },
  };
}
