import { type ArgumentsHost, Catch, type ExceptionFilter, HttpStatus } from '@nestjs/common';
import type { Response } from 'express';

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
 */
@Catch(DomainValidationError, CsvValidationError, CampaignQuotaExceeded)
export class CampaignExceptionFilter implements ExceptionFilter<Error> {
  catch(exception: Error, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const status =
      exception instanceof CampaignQuotaExceeded
        ? HttpStatus.PAYMENT_REQUIRED
        : HttpStatus.BAD_REQUEST;

    response.status(status).json(toBody(exception, status));
  }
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

  const validation = exception as DomainValidationError;

  return {
    statusCode: status,
    error: 'Bad Request',
    message: `${validation.field} ${validation.reason}`,
    details: { field: validation.field, reason: validation.reason },
  };
}
