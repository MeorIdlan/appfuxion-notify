import { type ArgumentsHost, Catch, type ExceptionFilter, HttpStatus } from '@nestjs/common';
import type { Response } from 'express';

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
 */
@Catch(DomainValidationError, CsvValidationError)
export class CampaignExceptionFilter implements ExceptionFilter<Error> {
  catch(exception: Error, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();

    response.status(HttpStatus.BAD_REQUEST).json(toBody(exception));
  }
}

function toBody(exception: Error): ErrorBody {
  if (exception instanceof CsvValidationError) {
    return {
      statusCode: HttpStatus.BAD_REQUEST,
      error: 'Bad Request',
      message: `line ${exception.row}: ${exception.field} ${exception.reason}`,
      details: { row: exception.row, field: exception.field, reason: exception.reason },
    };
  }

  const validation = exception as DomainValidationError;

  return {
    statusCode: HttpStatus.BAD_REQUEST,
    error: 'Bad Request',
    message: `${validation.field} ${validation.reason}`,
    details: { field: validation.field, reason: validation.reason },
  };
}
