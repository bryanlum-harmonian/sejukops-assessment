import { describe, expect, it } from "vitest";
import {
  malaysiaLocalInputToUtcIso,
  parseLocalDateParam,
  resolveCustomDateRange,
  resolveDateRange,
  localDateOf,
  utcIsoToMalaysiaLocalInput,
} from "@/lib/domain/dates";

// Fixed clock from specs/06: Friday 2026-12-11 11:32 MYT = 03:32Z.
const NOW = new Date("2026-12-11T03:32:00.000Z");

describe("Malaysia date ranges (T12/T18)", () => {
  it("computes today [start,end) UTC", () => {
    const range = resolveDateRange("today", NOW);
    expect(range.startUtc).toBe("2026-12-10T16:00:00.000Z");
    expect(range.endExclusiveUtc).toBe("2026-12-11T16:00:00.000Z");
    expect(range.timezone).toBe("Asia/Kuala_Lumpur");
  });

  it("computes Monday-start this week", () => {
    const range = resolveDateRange("this_week", NOW);
    expect(range.startUtc).toBe("2026-12-06T16:00:00.000Z");
    expect(range.endExclusiveUtc).toBe("2026-12-13T16:00:00.000Z");
  });

  it("computes last week", () => {
    const range = resolveDateRange("last_week", NOW);
    expect(range.startUtc).toBe("2026-11-29T16:00:00.000Z");
    expect(range.endExclusiveUtc).toBe("2026-12-06T16:00:00.000Z");
  });

  it("uses half-open boundaries (start included, end excluded)", () => {
    const range = resolveDateRange("today", NOW);
    const start = Date.parse(range.startUtc);
    const end = Date.parse(range.endExclusiveUtc);
    expect(start).toBeLessThan(end);
    expect(end - start).toBe(86_400_000);
    // A completion exactly at today's end belongs to tomorrow.
    expect(Date.parse("2026-12-11T16:00:00.000Z") >= end).toBe(true);
  });

  it("identifies Malaysia local date across UTC day boundary", () => {
    // 17:00Z on 10 Dec is 01:00 MYT on 11 Dec.
    expect(localDateOf(new Date("2026-12-10T17:00:00.000Z"))).toEqual({
      year: 2026,
      month: 12,
      day: 11,
    });
  });

  it("caps custom range at 90 days and rejects reversed dates", () => {
    expect(() =>
      resolveCustomDateRange(
        { year: 2026, month: 1, day: 1 },
        { year: 2026, month: 6, day: 1 },
        NOW
      )
    ).toThrow(/90 days/);
    expect(() =>
      resolveCustomDateRange(
        { year: 2026, month: 12, day: 10 },
        { year: 2026, month: 12, day: 1 },
        NOW
      )
    ).toThrow(/on or after/);
  });

  it("parses strict local dates and rejects normalization/impossible dates", () => {
    expect(parseLocalDateParam("2026-12-07")).toEqual({ year: 2026, month: 12, day: 7 });
    for (const value of [
      "2026-2-03",
      "07/12/2026",
      "2026-02-30",
      "2026-13-01",
      "not-a-date",
    ]) {
      expect(() => parseLocalDateParam(value)).toThrow();
    }
  });

  it("accepts a 90-day inclusive range and applies Malaysia boundaries", () => {
    const range = resolveCustomDateRange(
      { year: 2026, month: 9, day: 12 },
      { year: 2026, month: 12, day: 10 },
      NOW
    );
    expect(range.startUtc).toBe("2026-09-11T16:00:00.000Z");
    expect(range.endExclusiveUtc).toBe("2026-12-10T16:00:00.000Z");
  });
});

describe("period boundaries are half-open at Malaysia midnight (T12)", () => {
  it("keeps Sunday 23:59:59.999 in its week and starts the next week at Monday 00:00", () => {
    // Sunday 13 Dec 2026 23:59:59.999 MYT is 15:59:59.999Z; one millisecond later it is Monday 14 Dec.
    const lastInstantOfSunday = new Date("2026-12-13T15:59:59.999Z");
    const firstInstantOfMonday = new Date("2026-12-13T16:00:00.000Z");

    const sundayWeek = resolveDateRange("this_week", lastInstantOfSunday);
    expect(sundayWeek.startUtc).toBe("2026-12-06T16:00:00.000Z"); // Monday 7 Dec 00:00 MYT
    expect(sundayWeek.endExclusiveUtc).toBe("2026-12-13T16:00:00.000Z"); // Monday 14 Dec 00:00 MYT

    const mondayWeek = resolveDateRange("this_week", firstInstantOfMonday);
    expect(mondayWeek.startUtc).toBe("2026-12-13T16:00:00.000Z");
    expect(mondayWeek.endExclusiveUtc).toBe("2026-12-20T16:00:00.000Z");

    // Seen from Monday 00:00, "last week" is exactly the week that has just ended: no gap, no overlap.
    const lastWeek = resolveDateRange("last_week", firstInstantOfMonday);
    expect(lastWeek.startUtc).toBe(sundayWeek.startUtc);
    expect(lastWeek.endExclusiveUtc).toBe(sundayWeek.endExclusiveUtc);
  });

  it("makes consecutive days tile without a gap", () => {
    const today = resolveDateRange("today", NOW);
    const tomorrow = resolveDateRange("today", new Date(Date.parse(today.endExclusiveUtc)));
    expect(tomorrow.startUtc).toBe(today.endExclusiveUtc);
  });
});

describe("datetime-local values are read and written as Malaysia time (T18)", () => {
  it("renders a UTC instant as Malaysia wall clock", () => {
    expect(utcIsoToMalaysiaLocalInput("2026-12-14T02:00:00.000Z")).toBe("2026-12-14T10:00");
    // 17:30Z on 14 Dec is already 01:30 MYT on 15 Dec.
    expect(utcIsoToMalaysiaLocalInput("2026-12-14T17:30:00.000Z")).toBe("2026-12-15T01:30");
  });

  it("reads a datetime-local value as Malaysia time", () => {
    expect(malaysiaLocalInputToUtcIso("2026-12-14T10:00")).toBe("2026-12-14T02:00:00.000Z");
    expect(malaysiaLocalInputToUtcIso("2026-12-15T01:30")).toBe("2026-12-14T17:30:00.000Z");
    expect(malaysiaLocalInputToUtcIso("2026-12-14T10:00:30")).toBe("2026-12-14T02:00:30.000Z");
  });

  it("round-trips without shifting the appointment", () => {
    // Regression: the reschedule panel used to prefill UTC and read it back as browser-local time,
    // which moved a job 8 hours when the admin only typed a reason.
    for (const iso of [
      "2026-12-14T02:00:00.000Z",
      "2026-12-13T16:00:00.000Z",
      "2026-12-31T16:30:00.000Z",
      "2026-03-01T00:15:00.000Z",
    ]) {
      expect(malaysiaLocalInputToUtcIso(utcIsoToMalaysiaLocalInput(iso))).toBe(iso);
    }
  });

  it("rejects empty and impossible values instead of rolling them forward", () => {
    for (const value of [
      "",
      "   ",
      "2026-02-31T10:00",
      "2026-12-14T24:00",
      "2026-12-14T10:60",
      "2026-12-14",
      "14/12/2026 10:00",
    ]) {
      expect(malaysiaLocalInputToUtcIso(value)).toBeNull();
    }
    expect(utcIsoToMalaysiaLocalInput("not a date")).toBe("");
  });
});