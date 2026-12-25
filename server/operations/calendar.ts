export type CalendarRule = {
  zone: string;
  time: string;
  days: number[];
};

type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;
const MAX_EPOCH_MS = 8_640_000_000_000_000;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MAX_FORMATTER_CACHE = 64;
const MAX_CANDIDATE_DAYS = 400;

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(zone: string): Intl.DateTimeFormat {
  if (
    typeof zone !== "string" ||
    zone.length === 0 ||
    zone.trim() !== zone ||
    /^[+-]/.test(zone)
  ) {
    throw new RangeError(`Invalid IANA timezone: ${String(zone)}`);
  }

  const cached = formatterCache.get(zone);
  if (cached) {
    return cached;
  }

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    calendar: "gregory",
    numberingSystem: "latn",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  if (formatterCache.size >= MAX_FORMATTER_CACHE) {
    const oldestKey = formatterCache.keys().next().value;
    if (oldestKey !== undefined) {
      formatterCache.delete(oldestKey);
    }
  }
  formatterCache.set(zone, formatter);
  return formatter;
}

function parseTime(time: string): { hour: number; minute: number } {
  if (typeof time !== "string") {
    throw new RangeError(
      `Invalid time format (expected HH:mm): ${String(time)}`,
    );
  }
  const match = TIME_RE.exec(time);
  if (!match) {
    throw new RangeError(`Invalid time format (expected 24h HH:mm): ${time}`);
  }
  return {
    hour: Number(match[1]),
    minute: Number(match[2]),
  };
}

function parseDays(days: number[]): boolean[] {
  if (!Array.isArray(days) || days.length === 0 || days.length > 7) {
    throw new RangeError(
      "CalendarRule.days must be a non-empty array of unique integers 0..6.",
    );
  }
  const mask = [false, false, false, false, false, false, false];
  for (const day of days) {
    if (
      typeof day !== "number" ||
      !Number.isInteger(day) ||
      day < 0 ||
      day > 6
    ) {
      throw new RangeError(
        `Invalid weekday in CalendarRule.days: ${String(day)}`,
      );
    }
    if (mask[day]) {
      throw new RangeError(`Duplicate weekday in CalendarRule.days: ${day}`);
    }
    mask[day] = true;
  }
  return mask;
}

function utcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  return date.getTime();
}

function getZonedParts(dtf: Intl.DateTimeFormat, epochMs: number): ZonedParts {
  const parts = dtf.formatToParts(epochMs);
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;

  for (const part of parts) {
    switch (part.type) {
      case "year":
        year = Number(part.value);
        break;
      case "month":
        month = Number(part.value);
        break;
      case "day":
        day = Number(part.value);
        break;
      case "hour":
        hour = Number(part.value);
        break;
      case "minute":
        minute = Number(part.value);
        break;
      case "second":
        second = Number(part.value);
        break;
    }
  }

  if (hour === 24) {
    hour = 0;
  }

  return { year, month, day, hour, minute, second };
}

function getLocalWallMs(dtf: Intl.DateTimeFormat, epochMs: number): number {
  const parts = getZonedParts(dtf, epochMs);
  return utcMs(
    parts.year,
    parts.month,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
}

function getOffsetMs(dtf: Intl.DateTimeFormat, epochSecMs: number): number {
  return getLocalWallMs(dtf, epochSecMs) - epochSecMs;
}

function resolveFirstOccurrence(
  dtf: Intl.DateTimeFormat,
  targetWallMs: number,
): number | null {
  const probeBefore = targetWallMs - MS_PER_DAY;
  const probeAfter = targetWallMs + MS_PER_DAY;
  if (probeBefore < -MAX_EPOCH_MS || probeAfter > MAX_EPOCH_MS) {
    throw new RangeError("Timestamp is out of supported Date range.");
  }

  const offsetBefore = getOffsetMs(dtf, probeBefore);
  const offsetAfter = getOffsetMs(dtf, probeAfter);

  if (offsetBefore === offsetAfter) {
    const candidate = targetWallMs - offsetBefore;
    if (getLocalWallMs(dtf, candidate) === targetWallMs) {
      return candidate;
    }
    const offsetMid = getOffsetMs(dtf, targetWallMs);
    if (offsetMid !== offsetBefore) {
      const midCandidate = targetWallMs - offsetMid;
      if (getLocalWallMs(dtf, midCandidate) === targetWallMs) {
        return midCandidate;
      }
    }
    return null;
  }

  // Larger UTC offset yields an earlier epoch instant (targetWallMs - offset).
  // Checking descending offsets ensures we always return the first occurrence on repeated hours.
  const firstOffset = offsetBefore > offsetAfter ? offsetBefore : offsetAfter;
  const secondOffset = offsetBefore > offsetAfter ? offsetAfter : offsetBefore;

  const firstCandidate = targetWallMs - firstOffset;
  if (getLocalWallMs(dtf, firstCandidate) === targetWallMs) {
    return firstCandidate;
  }

  const secondCandidate = targetWallMs - secondOffset;
  if (getLocalWallMs(dtf, secondCandidate) === targetWallMs) {
    return secondCandidate;
  }

  // The requested local minute lies inside a gap. Locate the transition
  // without scanning the whole hour. Do not manufacture a skipped civil date.
  if (offsetAfter > offsetBefore) {
    let lo = firstCandidate,
      hi = secondCandidate;
    while (hi - lo > 1000) {
      const mid = lo + Math.floor((hi - lo) / 2000) * 1000;
      if (getLocalWallMs(dtf, mid) < targetWallMs) lo = mid;
      else hi = mid;
    }
    if (
      Math.floor(getLocalWallMs(dtf, hi) / MS_PER_DAY) ===
      Math.floor(targetWallMs / MS_PER_DAY)
    )
      return hi;
  }
  return null;
}

function nextMatchingStep(
  dayMask: boolean[],
  currentDow: number,
  minStep: number,
): number {
  for (let step = minStep; step <= 7; step += 1) {
    if (dayMask[(currentDow + step) % 7]) {
      return step;
    }
  }
  throw new RangeError("CalendarRule.days has no matching weekdays.");
}

/**
 * Pure schedule preview helper for owner-previewed local recurring report drafts.
 * Computes the next `count` (1..10) occurrence timestamps in epoch milliseconds strictly
 * after `after`, in ascending order. Does not schedule or execute any work.
 */
export function upcoming(
  rule: CalendarRule,
  after: number,
  count = 3,
): number[] {
  if (!rule || typeof rule !== "object") {
    throw new RangeError("CalendarRule must be an object.");
  }
  if (
    typeof after !== "number" ||
    !Number.isFinite(after) ||
    Math.abs(after) > MAX_EPOCH_MS
  ) {
    throw new RangeError(`Invalid after epoch ms: ${String(after)}`);
  }
  if (
    typeof count !== "number" ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 10
  ) {
    throw new RangeError(
      `count must be an integer between 1 and 10: ${String(count)}`,
    );
  }

  const dtf = getFormatter(rule.zone);
  const { hour, minute } = parseTime(rule.time);
  const dayMask = parseDays(rule.days);
  const timeOfDayMs = (hour * 60 + minute) * MS_PER_MINUTE;

  const afterSec = Math.floor(after / 1000) * 1000;
  const start = getZonedParts(dtf, afterSec);
  let dayUtcMs = utcMs(start.year, start.month, start.day, 0, 0, 0);
  if (dayUtcMs - MS_PER_DAY >= -MAX_EPOCH_MS + MS_PER_DAY) {
    dayUtcMs -= MS_PER_DAY;
  }

  let dow = new Date(dayUtcMs).getUTCDay();
  const initialStep = nextMatchingStep(dayMask, dow, 0);
  dayUtcMs += initialStep * MS_PER_DAY;
  dow = (dow + initialStep) % 7;

  const results: number[] = [];
  let checked = 0;

  while (results.length < count) {
    if (checked >= MAX_CANDIDATE_DAYS) {
      throw new RangeError(
        "Unable to find upcoming occurrences within search limit.",
      );
    }
    checked += 1;

    const targetWallMs = dayUtcMs + timeOfDayMs;
    const candidate = resolveFirstOccurrence(dtf, targetWallMs);
    if (
      candidate !== null &&
      candidate > after &&
      (results.length === 0 || candidate > results[results.length - 1])
    ) {
      results.push(candidate);
    }

    const step = nextMatchingStep(dayMask, dow, 1);
    dayUtcMs += step * MS_PER_DAY;
    dow = (dow + step) % 7;
  }

  return results;
}

// Daily UTC-noon offsets catch seasonal differences between browser and host
// even when the next three dates agree. Execution still checks exact epochs.
const profiles = new Map<string, string>();
export function yearOffsets(zone: string, at: number): string {
  const first = Math.floor(at / MS_PER_DAY);
  const key = zone + "@" + first;
  const cached = profiles.get(key);
  if (cached !== undefined) return cached;
  const formatter = getFormatter(zone);
  let signature = "",
    previous: number | undefined;
  for (let i = 0; i <= 366; i++) {
    const offset =
      getOffsetMs(formatter, (first + i + 0.5) * MS_PER_DAY) / MS_PER_MINUTE;
    if (offset !== previous) signature += i + "=" + offset + ";";
    previous = offset;
  }
  if (profiles.size >= 64) profiles.clear();
  profiles.set(key, signature);
  return signature;
}

export type ReportHours = { start: string; end: string };
export function insideHours(hours: ReportHours, time: string) {
  if (
    !TIME_RE.test(hours.start) ||
    !TIME_RE.test(hours.end) ||
    !TIME_RE.test(time)
  )
    return false;
  return hours.start < hours.end
    ? time >= hours.start && time < hours.end
    : hours.start > hours.end && (time >= hours.start || time < hours.end);
}
// Each shift belongs to its opening day. Resolve both boundaries to the
// first valid occurrence so a repeated hour cannot reopen a closed shift.
export function reportWindow(
  zone: string,
  hours: ReportHours | undefined,
  at: number,
) {
  if (!hours) return { open: true };
  if (hours.start === hours.end) throw Error("Choose two different times.");
  const dtf = getFormatter(zone);
  const today =
    Math.floor(getLocalWallMs(dtf, Math.floor(at / 1000) * 1000) / MS_PER_DAY) *
    MS_PER_DAY;
  const wall = (time: string) => {
    const { hour, minute } = parseTime(time);
    return (hour * 60 + minute) * MS_PER_MINUTE;
  };
  const a = wall(hours.start),
    b = wall(hours.end) + (hours.end < hours.start ? MS_PER_DAY : 0);
  for (let d = -1; d <= 4; d++) {
    const anchor = today + d * MS_PER_DAY;
    const start = resolveFirstOccurrence(dtf, anchor + a);
    const end = resolveFirstOccurrence(dtf, anchor + b);
    if (start === null || end === null || end <= start || end <= at) continue;
    return { open: start <= at, start, end };
  }
  throw Error("Cannot determine report hours.");
}
