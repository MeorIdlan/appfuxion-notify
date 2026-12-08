import type { Logger } from '@nestjs/common';

export type LogValue = string | number | boolean | null | undefined;

/**
 * One JSON object per line, so a log pipeline can index it (FR-18, FR-27). Fields carry
 * the identifiers the assessment asks for; secrets and message bodies must never reach
 * this helper - masked value objects are passed instead.
 */
export function logEvent(
  logger: Logger,
  event: string,
  fields: Record<string, LogValue> = {},
): void {
  const entries = Object.entries(fields).filter(([, value]) => value !== undefined);
  const line = JSON.stringify({ event, ...Object.fromEntries(entries) });

  if (event.endsWith('.failed')) {
    logger.warn(line);
    return;
  }

  logger.log(line);
}
