import { randomUUID } from 'node:crypto';

import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

export const CORRELATION_ID_HEADER = 'x-correlation-id';

/**
 * One id per request, echoed back, so a caller can follow its own upload through the API,
 * the queue, the worker and the provider logs (FR-18). An incoming id is trusted because it
 * is an observability value, not an authorisation one.
 */
@Injectable()
export class CorrelationIdMiddleware implements NestMiddleware {
  use(request: Request, response: Response, next: NextFunction): void {
    const incoming = request.headers[CORRELATION_ID_HEADER];
    const provided = (Array.isArray(incoming) ? incoming[0] : incoming)?.trim();
    const correlationId = provided !== undefined && provided.length > 0 ? provided : randomUUID();

    request.headers[CORRELATION_ID_HEADER] = correlationId;
    response.setHeader(CORRELATION_ID_HEADER, correlationId);

    next();
  }
}
