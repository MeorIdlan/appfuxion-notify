/**
 * Delivery channels the platform supports. Push is simulated end to end,
 * like email and SMS (see FR-11), so the vocabulary is the same for all three.
 */
export const CHANNELS = ['EMAIL', 'SMS', 'PUSH'] as const;

export type Channel = (typeof CHANNELS)[number];

/** Interface labels. Keep UI copy out of the apps so both apps say the same thing. */
export const CHANNEL_LABELS: Readonly<Record<Channel, string>> = {
  EMAIL: 'Email',
  SMS: 'SMS',
  PUSH: 'Push',
};

export function isChannel(value: string): value is Channel {
  return (CHANNELS as readonly string[]).includes(value);
}
