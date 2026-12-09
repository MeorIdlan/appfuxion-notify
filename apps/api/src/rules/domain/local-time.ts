/**
 * Wall-clock arithmetic in a named zone, without a date library. FR-26 needs two answers:
 * what the recipient's local hour is, and the UTC instant of the next 08:00 local. Both come
 * from Intl, which knows the zone's offset at any instant, including DST transitions.
 */

export interface LocalTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export function localTime(zone: string, at: Date): LocalTime {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(at);

  const value = (type: Intl.DateTimeFormatPartTypes): number => {
    const part = parts.find((candidate) => candidate.type === type);
    return Number(part?.value ?? 0);
  };

  // Some ICU builds report midnight as 24 under h23; normalise it.
  const hour = value('hour') % 24;

  return {
    year: value('year'),
    month: value('month'),
    day: value('day'),
    hour,
    minute: value('minute'),
  };
}

/**
 * The next time the zone's wall clock reads `hour`:00. Same day when that moment is still
 * ahead, otherwise the next day. The offset is resolved twice so a DST change between the
 * guess and the answer does not move the result by an hour.
 */
export function nextLocalHour(zone: string, at: Date, hour: number): Date {
  const local = localTime(zone, at);
  const daysAhead = local.hour >= hour ? 1 : 0;
  const day = new Date(Date.UTC(local.year, local.month - 1, local.day + daysAhead));

  return wallClockToUtc(zone, {
    year: day.getUTCFullYear(),
    month: day.getUTCMonth() + 1,
    day: day.getUTCDate(),
    hour,
    minute: 0,
  });
}

function wallClockToUtc(zone: string, local: LocalTime): Date {
  const wall = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, 0);
  // Resolve the offset at the naive instant, then re-resolve at the candidate: the second
  // pass is what keeps the answer at the intended wall clock across a DST change.
  const guess = new Date(wall - offsetMs(zone, new Date(wall)));

  return new Date(wall - offsetMs(zone, guess));
}

/** The zone's offset from UTC at that instant, in milliseconds. */
function offsetMs(zone: string, at: Date): number {
  const local = localTime(zone, at);
  const asUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, 0);

  return asUtc - Math.floor(at.getTime() / 60_000) * 60_000;
}
