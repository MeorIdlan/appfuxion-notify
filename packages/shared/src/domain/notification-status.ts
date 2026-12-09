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

/**
 * Allowed notification transitions. FAILED can go back to PENDING because a manual
 * re-enqueue and a planned retry both restore the job to the queue (FR-14), and to
 * PROCESSING because a worker may claim a failed job directly.
 */
const NOTIFICATION_TRANSITIONS: Readonly<
  Record<NotificationStatus, readonly NotificationStatus[]>
> = {
  PENDING: ['PROCESSING', 'SKIPPED', 'DELAYED', 'DISCARDED'],
  // A rule runs on a claimed message, so a refusal from PROCESSING is legal too.
  PROCESSING: ['SENT', 'FAILED', 'DELAYED', 'SKIPPED', 'DISCARDED'],
  SENT: [],
  FAILED: ['PROCESSING', 'PENDING'],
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
