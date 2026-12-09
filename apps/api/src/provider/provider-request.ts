import { BadRequestException } from '@nestjs/common';

export interface ProviderRecipient {
  recipientId: string;
  email: string | null;
  phone: string | null;
}

/** What the worker posts to the provider (FR-11). */
export interface ProviderSendRequest {
  tenantId: string;
  campaignId: string;
  jobId: string;
  attempt: number;
  idempotencyKey: string | null;
  correlationId: string | null;
  recipient: ProviderRecipient;
  subject: string;
  body: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * The provider is an external API, so it validates its own input rather than trusting the
 * worker: a malformed body is a 400, and an address the channel cannot use is a 422 at
 * send time (the worker treats that as terminal, not as a retry).
 */
export function parseProviderSendRequest(
  body: unknown,
  idempotencyKey: string | undefined,
  correlationId?: string,
): ProviderSendRequest {
  if (typeof body !== 'object' || body === null) {
    throw new BadRequestException('a JSON object is required');
  }

  const input = body as Record<string, unknown>;

  return {
    tenantId: requireUuid(input.tenantId, 'tenantId'),
    campaignId: requireUuid(input.campaignId, 'campaignId'),
    jobId: requireUuid(input.jobId, 'jobId'),
    attempt: typeof input.attempt === 'number' && input.attempt > 0 ? input.attempt : 1,
    idempotencyKey: idempotencyKey?.trim() || null,
    correlationId: correlationId?.trim() || null,
    recipient: parseRecipient(input.recipient),
    subject: requireString(input.subject, 'subject'),
    body: requireString(input.body, 'body'),
  };
}

function parseRecipient(value: unknown): ProviderRecipient {
  if (typeof value !== 'object' || value === null) {
    throw new BadRequestException('recipient is required');
  }

  const recipient = value as Record<string, unknown>;

  return {
    recipientId: requireString(recipient.recipientId, 'recipient.recipientId'),
    email: optionalString(recipient.email),
    phone: optionalString(recipient.phone),
  };
}

function requireUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID.test(value.trim())) {
    throw new BadRequestException(`${field} must be a uuid`);
  }

  return value.trim().toLowerCase();
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new BadRequestException(`${field} is required`);
  }

  return value;
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}
