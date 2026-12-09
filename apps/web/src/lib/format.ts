const NUMBER = new Intl.NumberFormat('en-US');
const DATE_TIME = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatCount(value: number): string {
  return NUMBER.format(value);
}

/** The operator reads these in their own zone; the API sends UTC ISO strings. */
export function formatDateTime(value: string | Date): string {
  return DATE_TIME.format(typeof value === 'string' ? new Date(value) : value);
}

/** "just now", "12s ago", "4m ago" — an age, never a claim about freshness. */
export function formatAge(from: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - from) / 1000));

  if (seconds < 2) {
    return 'just now';
  }

  if (seconds < 60) {
    return `${String(seconds)}s ago`;
  }

  const minutes = Math.floor(seconds / 60);

  if (minutes < 60) {
    return `${String(minutes)}m ago`;
  }

  const hours = Math.floor(minutes / 60);
  return `${String(hours)}h ago`;
}

/** First eight characters of a UUID: enough to compare by eye, short enough for a table cell. */
export function shortId(id: string): string {
  return id.slice(0, 8);
}
