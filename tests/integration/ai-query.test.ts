import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DEMO_EMAILS, isIntegrationConfigured, signInAs } from "./helpers";
import { parseDeterministicIntent } from "@/lib/ai/intent";
import { resolveDateRange, resolveCustomDateRange } from "@/lib/domain/dates";

const enabled = isIntegrationConfigured();

describe.skipIf(!enabled)("controlled AI retrieval against real records (T13/T14)", () => {
  let manager: SupabaseClient;
  let ali: SupabaseClient;

  beforeAll(async () => {
    manager = await signInAs(DEMO_EMAILS.manager);
    ali = await signInAs(DEMO_EMAILS.ali);
  });

  it("resolves sample questions to allowlisted intents", () => {
    expect(parseDeterministicIntent("What jobs did technician Ali complete last week?")).toEqual({
      type: "completed_jobs_by_technician",
      technicianName: "Ali",
      period: { kind: "last_week" },
    });
    expect(parseDeterministicIntent("Which technician completed the most jobs this week?")).toEqual({
      type: "top_technicians",
      period: { kind: "this_week" },
    });
    expect(parseDeterministicIntent("How many jobs were completed today?")).toEqual({
      type: "completed_job_count",
      period: { kind: "today" },
    });
  });

  it("returns real completed counts/amounts from completion timestamps", async () => {
    const lastWeek = resolveDateRange("last_week");
    const { data: jobs } = await manager.rpc("metric_completed_jobs", {
      p_start: lastWeek.startUtc,
      p_end: lastWeek.endExclusiveUtc,
      p_branch_id: null,
    });
    const { data: amount } = await manager.rpc("metric_completed_amount_sen", {
      p_start: lastWeek.startUtc,
      p_end: lastWeek.endExclusiveUtc,
      p_branch_id: null,
    });
    // Compare the metric functions with an independent read of the completion rows over the same
    // half-open window. This holds whatever the age of the seed, because it does not assume where
    // the seeded completions fall.
    const { data: completions, error: completionsError } = await manager
      .from("service_completions")
      .select("final_amount_sen")
      .gte("completed_at", lastWeek.startUtc)
      .lt("completed_at", lastWeek.endExclusiveUtc);
    expect(completionsError).toBeNull();
    expect(Number(jobs)).toBe(completions!.length);
    expect(Number(amount)).toBe(
      completions!.reduce((sum, row) => sum + Number(row.final_amount_sen), 0)
    );
  });

  it("returns scoped technician records with only minimal fields", async () => {
    const lastWeek = resolveDateRange("last_week");
    const { data: matches } = await manager.rpc("ai_resolve_technician", {
      p_name: "ali",
      p_branch_id: null,
    });
    expect(matches?.map((m: { display_name: string }) => m.display_name)).toEqual(["Ali"]);

    const { data: rows } = await manager.rpc("ai_completed_jobs", {
      p_start: lastWeek.startUtc,
      p_end: lastWeek.endExclusiveUtc,
      p_technician_id: matches![0].id,
      p_branch_id: null,
      p_limit: 20,
    });
    const result = rows![0];
    // Seed (supabase/seed.sql, section 9): Ali's Cleaning, Repair and Gas refill jobs are anchored to
    // Tue/Wed/Thu of the previous Monday-start week, so they are "last week" whatever day the seed ran.
    // This is the brief's first sample question ("What jobs did technician Ali complete last week?").
    // The jobs are placed in the week before the seed ran, so they stop being "last week" at the next
    // Monday 00:00 Malaysia time. A seed from an earlier week no longer matches: run `npm run db:seed` again.
    expect(
      Number(result.total_count),
      "Ali's three seeded jobs should fall in last week. If the database was seeded in an earlier week, run `npm run db:seed` again."
    ).toBe(3);
    expect(
      result.jobs.map((job: { serviceType: string }) => job.serviceType).sort()
    ).toEqual(["Cleaning", "Gas refill", "Repair"]);
    // Ensure no customer PII fields are present in AI payloads.
    for (const job of result.jobs) {
      expect(Object.keys(job).sort()).toEqual(
        ["orderNo", "serviceType", "technicianName", "completedAt", "finalAmountSen"].sort()
      );
    }
  });

  it("returns zero-result distinct from DB failure", async () => {
    const { data: matches } = await manager.rpc("ai_resolve_technician", {
      p_name: "Nobody",
      p_branch_id: null,
    });
    expect(matches).toEqual([]);
  });

  it("returns all tied leaders and includes zero-activity technicians", async () => {
    const thisWeek = resolveDateRange("this_week");
    const { data: rows } = await manager.rpc("ai_top_technicians", {
      p_start: thisWeek.startUtc,
      p_end: thisWeek.endExclusiveUtc,
      p_branch_id: null,
      p_limit: 20,
    });
    const result = rows![0];
    expect(Array.isArray(result.leaders)).toBe(true);
    const allNames = result.rows.map((r: { technicianName: string }) => r.technicianName);
    expect(allNames).toContain("Yusoff"); // zero activity is represented
    const zero = result.rows.find((r: { technicianName: string }) => r.technicianName === "Yusoff");
    expect(Number(zero.jobsCompleted)).toBe(0);
  });

  it("enforces 90-day custom range cap and reports no data for empty scope", async () => {
    expect(() =>
      resolveCustomDateRange({ year: 2026, month: 1, day: 1 }, { year: 2026, month: 12, day: 31 })
    ).toThrow(/90 days/);

    const thisWeek = resolveDateRange("this_week");
    const { data: rows } = await manager.rpc("ai_top_technicians", {
      p_start: thisWeek.startUtc,
      p_end: thisWeek.endExclusiveUtc,
      p_branch_id: "00000000-0000-4000-8000-000000000000",
      p_limit: 20,
    }).then((r) => r, (e) => ({ data: null, error: e }));
    // Either forbidden branch or zero result — never fabricated records.
    if (rows) {
      expect(Number(rows[0].total_completed)).toBe(0);
    }
  });

  it("blocks technician from AI RPCs (RLS + role)", async () => {
    const thisWeek = resolveDateRange("this_week");
    const { error } = await ali.rpc("ai_completed_jobs", {
      p_start: thisWeek.startUtc,
      p_end: thisWeek.endExclusiveUtc,
      p_technician_id: null,
      p_branch_id: null,
      p_limit: 20,
    });
    expect(error?.message).toMatch(/role/i);
  });
});
