import { describe, expect, it } from "vitest";
import { parseDeterministicIntent, parsePeriod } from "@/lib/ai/intent";

describe("assistant reporting periods", () => {
  it("distinguishes an explicit quick period from the omitted-period default", () => {
    expect(parsePeriod("How many jobs were completed?")).toEqual({
      ok: true,
      period: { kind: "this_week" },
    });
    expect(parsePeriod("How many jobs were completed this week?")).toEqual({
      ok: true,
      period: { kind: "this_week" },
      explicit: true,
    });
  });

  it.each([
    "How many jobs were completed last month?",
    "How many jobs were completed last-month?",
    "How many jobs were completed during November?",
    "How many jobs were completed December?",
    "How many jobs were completed in December?",
    "How many jobs were completed last December?",
    "How many jobs were completed by March?",
    "How many jobs were completed December 5th?",
    "How many jobs were completed this year?",
    "How many jobs were completed in the past 30 days?",
    "How many jobs were completed in the last five business days?",
    "How many jobs were completed in the last five working days?",
    "How many jobs were completed in the last couple of days?",
    "How many jobs were completed in the past couple of weeks?",
    "How many jobs were completed for 3 days?",
    "How many jobs were completed 3 days?",
    "How many jobs were completed three days?",
    "How many jobs were completed two months ago?",
    "How many jobs were completed on Monday?",
    "How many jobs were completed in Q4?",
    "How many jobs were completed all time?",
    "How many jobs were completed since last week?",
    "How many jobs were completed in the week starting 2025-12-01?",
    "How many jobs were completed today and last week?",
    "How many jobs were completed this week versus last month?",
    "How many jobs were completed on 01/12/2025?",
    "How many jobs were completed 01/12?",
    "How many jobs were completed this morning?",
    "How many jobs were completed this afternoon?",
    "How many jobs were completed last night?",
    "How many jobs were completed in the evening?",
    "How many jobs were completed at noon?",
    "How many jobs were completed at midnight?",
  ])("asks for clarification instead of querying this week for %s", (question) => {
    expect(parseDeterministicIntent(question)).toMatchObject({ type: "clarification" });
  });

  it.each([
    "What jobs did technician March complete?",
    "What jobs did technician May complete this week?",
    "How many jobs were completed by technician March?",
    "How many jobs did technician April complete today?",
  ])("does not mistake a month-like technician name for a period: %s", (question) => {
    expect(parseDeterministicIntent(question)).toMatchObject({
      type: "completed_jobs_by_technician",
    });
  });

  it("uses a strict ISO calendar date as a single-day reporting range", () => {
    expect(parseDeterministicIntent("How many jobs were completed on 2025-12-01?")).toEqual({
      type: "completed_job_count",
      period: { kind: "custom", startDate: "2025-12-01", endDate: "2025-12-01" },
    });
  });

  it.each([
    "What jobs did technician Ali complete from 2025-12-01 to 2025-12-06?",
    "What jobs did technician Ali complete from 2025-12-01 until 2025-12-06?",
    "What jobs did technician Ali complete between 2025-12-01 and 2025-12-06?",
    "What jobs did technician Ali complete 2025-12-01–2025-12-06?",
    "What jobs did technician Ali complete 2025-12-01 through 2025-12-06?",
  ])("uses the two specified dates for %s", (question) => {
    expect(parseDeterministicIntent(question)).toEqual({
      type: "completed_jobs_by_technician",
      technicianName: "Ali",
      period: { kind: "custom", startDate: "2025-12-01", endDate: "2025-12-06" },
    });
  });

  it.each([
    ["on 2025-02-30", "valid calendar date"],
    ["from 2025-12-07 to 2025-12-01", "End date must be on or after start date"],
    ["from 2025-01-01 to 2025-04-01", "cannot exceed 90 days"],
    ["from 2100-01-01 to 2100-01-02", "cannot extend beyond tomorrow"],
    ["since 2025-12-01", "specific date or two dates"],
    ["before 2025-12-01", "specific date or two dates"],
    ["after 2025-12-01", "specific date or two dates"],
    ["until 2025-12-01", "specific date or two dates"],
    ["by 2025-12-01", "specific date or two dates"],
    ["2025-12-01 to", "specific date or two dates"],
    ["on 2025-12-01 and 2025-12-07", "specific date or two dates"],
    ["today or 2025-12-01", "single reporting period"],
  ])("rejects invalid or ambiguous date input %s", (period, reason) => {
    expect(parsePeriod(`How many jobs were completed ${period}?`)).toEqual({
      ok: false,
      reason: expect.stringContaining(reason),
    });
  });
});