import { createHash } from 'node:crypto';

import type { Logger } from '@nestjs/common';

export type LogValue = string | number | boolean | null | undefined;

/** A field whose value is message content, never safe to print (FR-27). */
const MESSAGE_FIELDS = new Set(['body', 'subject', 'template', 'message', 'text', 'content']);

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
// A phone-shaped run: an optional +, then digits with common separators. The lookarounds
// stop it matching inside a UUID or an ISO timestamp (a date is followed by "T" there).
const PHONE = /(?<![\w+])\+?\d[\d\s().-]{6,}\d(?![\w])/g;

/**
 * One JSON object per line, so a log pipeline can index it (FR-18, FR-27). Fields carry the
 * identifiers the assessment asks for, and PII is removed here rather than trusted to the
 * caller: an address in any string is masked, and a message-like field is reduced to a hash
 * and a length. A caller that passes a raw body still cannot leak it.
 */
export function logEvent(
  logger: Logger,
  event: string,
  fields: Record<string, LogValue> = {},
): void {
  const entries = Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key, redactField(key, value)] as const);
  const line = JSON.stringify({ event, ...Object.fromEntries(entries) });

  if (event.endsWith('.failed')) {
    logger.warn(line);
    return;
  }

  logger.log(line);
}

/** Everything a log line may contain, with PII removed (FR-27). */
export function redactField(key: string, value: LogValue): LogValue {
  if (typeof value !== 'string') {
    return value;
  }

  if (MESSAGE_FIELDS.has(key.toLowerCase())) {
    return maskMessage(value);
  }

  return redactPii(value);
}

/** Masks emails and phone numbers anywhere in free text, including a message or an error. */
export function redactPii(value: string): string {
  return value.replace(EMAIL, maskEmail).replace(PHONE, maskPhoneNumber);
}

/** A stable fingerprint of message content, for correlating logs without storing the text. */
export function maskMessage(value: string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex').slice(0, 12)} length:${value.length}`;
}

function maskEmail(value: string): string {
  const at = value.indexOf('@');
  return `${value.slice(0, 1)}***${value.slice(at)}`;
}

function maskPhoneNumber(value: string): string {
  const digits = value.replace(/\D/g, '');

  // Too short to be a phone, too long to be one, or a bare date: leave it as it is.
  if (digits.length < 8 || digits.length > 15 || /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return value;
  }

  const visible = digits.slice(-2);

  return `${'*'.repeat(digits.length - visible.length)}${visible}`;
}
