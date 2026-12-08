/**
 * Per-recipient delivery lifecycle (FR-12). SKIPPED, DELAYED and DISCARDED
 * are produced by the rule engine, not by the provider.
 */
export const NOTIFICATION_STATUSES = [
  'PENDING',
  'PROCESSING',
  'SENT',
  'FAILED',
  'SKIPPED',
  'DELAYED',
  'DISCARDED',
] as const;

export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];

const NOTIFICATION_TRANSITIONS: Readonly<
  Record<NotificationStatus, readonly NotificationStatus[]>
> = {
  PENDING: ['PROCESSING', 'SKIPPED', 'DELAYED', 'DISCARDED'],
  PROCESSING: ['SENT', 'FAILED', 'DELAYED'],
  SENT: [],
  FAILED: ['PROCESSING'],
  SKIPPED: [],
  DELAYED: ['PROCESSING', 'SKIPPED', 'DISCARDED'],
  DISCARDED: [],
};

const TERMINAL_NOTIFICATION_STATUSES: readonly NotificationStatus[] = [
  'SENT',
  'SKIPPED',
  'DISCARDED',
];

export function canTransitionNotification(
  from: NotificationStatus,
  to: NotificationStatus,
): boolean {
  return NOTIFICATION_TRANSITIONS[from].includes(to);
}

/** A failed delivery can be retried; everything else terminal cannot. */
export function isRetryableNotificationStatus(status: NotificationStatus): boolean {
  return status === 'FAILED';
}

export function isTerminalNotificationStatus(status: NotificationStatus): boolean {
  return TERMINAL_NOTIFICATION_STATUSES.includes(status);
}
