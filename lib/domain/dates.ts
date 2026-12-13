/**
 * Malaysia-only period helpers.
 *
 * All ranges are half-open [start, end) UTC instants, so an event exactly on
 * the end boundary belongs to the next period. The server clock is authoritative.
 */

export const MALAYSIA_TIMEZONE = "Asia/Kuala_Lumpur";
export const MALAYSIA_UTC_OFFSET_MINUTES = 8 * 60;
export const MAX_CUSTOM_RANGE_DAYS = 90;

export type PeriodKind = "today" | "this_week" | "last_week" | "custom";

export interface DateRange {
  kind: PeriodKind;
  label: string;
  startUtc: string;
  endExclusiveUtc: string;
  timezone: typeof MALAYSIA_TIMEZONE;
}

export interface LocalDateInput {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
}

/** Shift a UTC instant to the wall clock a person in Malaysia sees. */
function toMalaysiaWallClock(utc: Date): Date {
  return new Date(utc.getTime() + MALAYSIA_UTC_OFFSET_MINUTES * 60_000);
}

/** Convert a Malaysia local calendar date (midnight) into a UTC instant. */
function malaysiaMidnightToUtc(input: LocalDateInput): Date {
  const asUtc = Date.UTC(input.year, input.month - 1, input.day, 0, 0, 0, 0);
  return new Date(asUtc - MALAYSIA_UTC_OFFSET_MINUTES * 60_000);
}

function addUtcDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000);
}

export function localDateOf(utc: Date): LocalDateInput {
  const wall = toMalaysiaWallClock(utc);
  return {
    year: wall.getUTCFullYear(),
    month: wall.getUTCMonth() + 1,
    day: wall.getUTCDate(),
  };
}

/** Week starts Monday 00:00 Malaysia time and ends next Monday exclusive. */
export function resolveDateRange(
  kind: Exclude<PeriodKind, "custom">,
  now: Date = new Date()
): DateRange {
  const today = localDateOf(now);
  const todayStart = malaysiaMidnightToUtc(today);

  if (kind === "today") {
    return {
      kind,
      label: "Today",
      startUtc: todayStart.toISOString(),
      endExclusiveUtc: addUtcDays(todayStart, 1).toISOString(),
      timezone: MALAYSIA_TIMEZONE,
    };
  }

  // Day-of-week must be derived from the Malaysia calendar date, not the UTC
  // instant (Malaysia midnight is 16:00Z on the previous UTC day).
  // JS getUTCDay(): 0=Sunday..6=Saturday. Monday-based offset:
  const dayOfWeek = new Date(
    Date.UTC(today.year, today.month - 1, today.day)
  ).getUTCDay();
  const daysSinceMonday = (dayOfWeek + 6) % 7;
  const thisMonday = addUtcDays(todayStart, -daysSinceMonday);

  if (kind === "this_week") {
    return {
      kind,
      label: "This week",
      startUtc: thisMonday.toISOString(),
      endExclusiveUtc: addUtcDays(thisMonday, 7).toISOString(),
      timezone: MALAYSIA_TIMEZONE,
    };
  }

  const lastMonday = addUtcDays(thisMonday, -7);
  return {
    kind,
    label: "Last week",
    startUtc: lastMonday.toISOString(),
    endExclusiveUtc: thisMonday.toISOString(),
    timezone: MALAYSIA_TIMEZONE,
  };
}

function isValidLocalDate(input: LocalDateInput): boolean {
  if (
    !Number.isInteger(input.year) ||
    !Number.isInteger(input.month) ||
    !Number.isInteger(input.day) ||
    input.year < 2000 ||
    input.year > 2100
  ) {
    return false;
  }
  const asUtc = new Date(Date.UTC(input.year, input.month - 1, input.day));
  return (
    asUtc.getUTCFullYear() === input.year &&
    asUtc.getUTCMonth() === input.month - 1 &&
    asUtc.getUTCDate() === input.day
  );
}

/** Parse a strict YYYY-MM-DD local calendar date without Date normalization. */
export function parseLocalDateParam(value: string): LocalDateInput {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new Error("Dates must use YYYY-MM-DD format.");
  const input = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  if (!isValidLocalDate(input)) throw new Error("Enter a valid calendar date.");
  return input;
}

export function resolveCustomDateRange(
  startDate: LocalDateInput,
  endDate: LocalDateInput,
  now: Date = new Date()
): DateRange {
  if (!isValidLocalDate(startDate) || !isValidLocalDate(endDate)) {
    throw new Error("Enter a valid calendar date.");
  }
  const start = malaysiaMidnightToUtc(startDate);
  const endStart = malaysiaMidnightToUtc(endDate);
  if (endStart.getTime() < start.getTime()) {
    throw new Error("End date must be on or after start date.");
  }
  const endExclusive = addUtcDays(endStart, 1);
  const spanDays = Math.round((endExclusive.getTime() - start.getTime()) / 86_400_000);
  if (spanDays > MAX_CUSTOM_RANGE_DAYS) {
    throw new Error(`Custom range cannot exceed ${MAX_CUSTOM_RANGE_DAYS} days.`);
  }
  const tomorrow = addUtcDays(malaysiaMidnightToUtc(localDateOf(now)), 1);
  if (endExclusive.getTime() > addUtcDays(tomorrow, 1).getTime()) {
    throw new Error("Custom range cannot extend beyond tomorrow.");
  }
  return {
    kind: "custom",
    label: "Custom range",
    startUtc: start.toISOString(),
    endExclusiveUtc: endExclusive.toISOString(),
    timezone: MALAYSIA_TIMEZONE,
  };
}

/** Format an instant as Malaysia wall-clock time for display/messages. */
export function formatMalaysiaDateTime(utcIso: string): string {
  return new Intl.DateTimeFormat("en-MY", {
    timeZone: MALAYSIA_TIMEZONE,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(utcIso));
}

export function formatMalaysiaDate(utcIso: string): string {
  return new Intl.DateTimeFormat("en-MY", {
    timeZone: MALAYSIA_TIMEZONE,
    dateStyle: "medium",
  }).format(new Date(utcIso));
}

export function formatMalaysiaTime(utcIso: string): string {
  return new Intl.DateTimeFormat("en-MY", {
    timeZone: MALAYSIA_TIMEZONE,
    timeStyle: "short",
  }).format(new Date(utcIso));
}

/**
 * `<input type="datetime-local">` holds a wall-clock string with no zone. The product runs on
 * Malaysia time, so the value is always read and written as Malaysia time, whatever zone the
 * browser itself is in. Using `new Date(value)` instead would read it in the browser's zone.
 */
const MALAYSIA_LOCAL_INPUT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/** UTC instant to a `YYYY-MM-DDTHH:mm` Malaysia wall-clock value for a datetime-local input. */
export function utcIsoToMalaysiaLocalInput(utcIso: string): string {
  const instant = new Date(utcIso);
  if (Number.isNaN(instant.getTime())) return "";
  return toMalaysiaWallClock(instant).toISOString().slice(0, 16);
}

/**
 * A datetime-local value read as Malaysia time, returned as a UTC ISO string. Returns null for an
 * empty value or one that is not a real date and time (for example 31 February or 24:00).
 */
export function malaysiaLocalInputToUtcIso(value: string): string | null {
  const match = MALAYSIA_LOCAL_INPUT.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const wallClock = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  // Date.UTC rolls impossible values forward, so insist on an exact round trip.
  if (
    wallClock.getUTCFullYear() !== year ||
    wallClock.getUTCMonth() !== month - 1 ||
    wallClock.getUTCDate() !== day ||
    wallClock.getUTCHours() !== hour ||
    wallClock.getUTCMinutes() !== minute ||
    wallClock.getUTCSeconds() !== second
  ) {
    return null;
  }
  return new Date(wallClock.getTime() - MALAYSIA_UTC_OFFSET_MINUTES * 60_000).toISOString();
}