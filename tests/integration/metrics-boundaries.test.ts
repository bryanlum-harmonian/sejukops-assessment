import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  cleanupOrders,
  createSyntheticOrder,
  DEMO_EMAILS,
  isIntegrationConfigured,
  serviceClient,
  signInAs,
} from "./helpers";
import { resolveDateRange } from "@/lib/domain/dates";

/**
 * T12 against the real metric functions. The dashboard and the AI window both count a job by its
 * completion timestamp in a half-open range [start, end), and the week is Monday 00:00 to the next
 * Monday 00:00 in Malaysia time. Eight completions are placed on the exact edges of those ranges,
 * 1 ms either side of midnight, so a `<=` instead of `<`, or a UTC day instead of a Malaysia day,
 * changes a count and fails here.
 *
 * The clock is fixed to Wednesday 5 March 2031, 12:00 Malaysia time, far from every other fixture.
 */

const enabled = isIntegrationConfigured();
const orderIds: string[] = [];

const NOW = new Date("2031-03-05T04:00:00.000Z");
const thisWeek = resolveDateRange("this_week", NOW);
const lastWeek = resolveDateRange("last_week", NOW);
const today = resolveDateRange("today", NOW);
const nextWeek = {
  startUtc: thisWeek.endExclusiveUtc,
  endExclusiveUtc: new Date(Date.parse(thisWeek.endExclusiveUtc) + 7 * 86_400_000).toISOString(),
};

function shifted(iso: string, deltaMs: number): string {
  return new Date(Date.parse(iso) + deltaMs).toISOString();
}

const QUOTE_SEN = 10_000;

/** Each completion gets a distinct extra charge so every sum identifies exactly which jobs it holds. */
const fixtures = [
  { key: "A", when: "Sunday 23:59:59.999 (last week)", at: shifted(thisWeek.startUtc, -1), extraSen: 100 },
  { key: "B", when: "Monday 00:00:00.000", at: thisWeek.startUtc, extraSen: 200 },
  // C and E also go on to be reviewed and closed: a completed job counts whatever its later status.
  { key: "C", when: "Tuesday 23:59:59.999", at: shifted(today.startUtc, -1), extraSen: 300, reach: "reviewed" },
  { key: "D", when: "Wednesday 00:00:00.000", at: today.startUtc, extraSen: 400 },
  { key: "E", when: "Wednesday 23:59:59.999", at: shifted(today.endExclusiveUtc, -1), extraSen: 500, reach: "closed" },
  { key: "F", when: "Thursday 00:00:00.000", at: today.endExclusiveUtc, extraSen: 600 },
  { key: "G", when: "Sunday 23:59:59.999 (end of week)", at: shifted(thisWeek.endExclusiveUtc, -1), extraSen: 700 },
  { key: "H", when: "next Monday 00:00:00.000", at: thisWeek.endExclusiveUtc, extraSen: 800 },
];

function amountOf(keys: string[]): number {
  return fixtures
    .filter((fixture) => keys.includes(fixture.key))
    .reduce((sum, fixture) => sum + QUOTE_SEN + fixture.extraSen, 0);
}

describe("fixed clock for the boundary tests (T12)", () => {
  it("resolves the weeks and the day at Malaysia midnight", () => {
    expect(lastWeek.startUtc).toBe("2031-02-23T16:00:00.000Z"); // Mon 24 Feb 00:00 MYT
    expect(thisWeek.startUtc).toBe("2031-03-02T16:00:00.000Z"); // Mon 3 Mar 00:00 MYT
    expect(thisWeek.endExclusiveUtc).toBe("2031-03-09T16:00:00.000Z"); // Mon 10 Mar 00:00 MYT
    expect(lastWeek.endExclusiveUtc).toBe(thisWeek.startUtc);
    expect(today.startUtc).toBe("2031-03-04T16:00:00.000Z"); // Wed 5 Mar 00:00 MYT
    expect(today.endExclusiveUtc).toBe("2031-03-05T16:00:00.000Z"); // Thu 6 Mar 00:00 MYT
  });
});

describe.skipIf(!enabled)("dashboard and AI counts on the edges of day and week ranges (T12)", () => {
  let manager: SupabaseClient;
  let service: SupabaseClient;
  let aliId: string;

  beforeAll(async () => {
    const admin = await signInAs(DEMO_EMAILS.admin);
    const ali = await signInAs(DEMO_EMAILS.ali);
    manager = await signInAs(DEMO_EMAILS.manager);
    service = serviceClient();
    // An interrupted earlier run can leave its fixtures at these fixed 2031 timestamps, where they
    // would be counted again. Remove them first.
    const { data: leftovers } = await service.from("orders").select("id").like("customer_name", "Boundary _");
    await cleanupOrders(
      service,
      (leftovers ?? []).map((row) => row.id)
    );
    const { data: profile } = await admin
      .from("profiles")
      .select("id")
      .eq("display_name", "Ali")
      .single();
    aliId = profile!.id;

    for (const fixture of fixtures) {
      const order = await createSyntheticOrder({
        admin,
        customerName: `Boundary ${fixture.key}`,
        quotedSen: QUOTE_SEN,
        technicianId: aliId,
      });
      orderIds.push(order.id);
      const { data: started, error: startError } = await ali.rpc("start_order", {
        p_order_id: order.id,
        p_expected_version: order.version,
      });
      expect(startError).toBeNull();
      const { error: completeError } = await ali.rpc("complete_order", {
        p_order_id: order.id,
        p_expected_version: started.version,
        p_work_done: `Boundary fixture ${fixture.key}`,
        p_extra_charges_sen: fixture.extraSen,
        p_remarks: null,
      });
      expect(completeError).toBeNull();
      if (fixture.reach) {
        const { data: done } = await service.from("orders").select("version").eq("id", order.id).single();
        const { error: reviewError } = await manager.rpc("review_order", {
          p_order_id: order.id,
          p_expected_version: done!.version,
          p_review_notes: `Boundary fixture ${fixture.key}`,
        });
        expect(reviewError).toBeNull();
        if (fixture.reach === "closed") {
          const { data: reviewed } = await service.from("orders").select("version").eq("id", order.id).single();
          const { error: closeError } = await manager.rpc("close_order", {
            p_order_id: order.id,
            p_expected_version: reviewed!.version,
          });
          expect(closeError).toBeNull();
        }
      }
      const { error: moveError } = await service
        .from("service_completions")
        .update({ completed_at: fixture.at })
        .eq("order_id", order.id);
      expect(moveError).toBeNull();
    }
  });

  afterAll(async () => {
    if (service) await cleanupOrders(service, orderIds);
  });

  const windows = [
    { name: "last week", range: lastWeek, keys: ["A"] },
    { name: "this week", range: thisWeek, keys: ["B", "C", "D", "E", "F", "G"] },
    { name: "today", range: today, keys: ["D", "E"] },
    { name: "next week", range: nextWeek, keys: ["H"] },
  ];

  it.each(windows)("counts $name from start (included) to end (excluded)", async ({ range, keys }) => {
    const args = { p_start: range.startUtc, p_end: range.endExclusiveUtc, p_branch_id: null };
    const [jobs, amount] = await Promise.all([
      manager.rpc("metric_completed_jobs", args),
      manager.rpc("metric_completed_amount_sen", args),
    ]);
    expect(jobs.error).toBeNull();
    expect(Number(jobs.data)).toBe(keys.length);
    expect(Number(amount.data)).toBe(amountOf(keys));
  });

  it.each(windows)("leaderboard for $name credits Ali and leaves everyone else at zero", async ({ range, keys }) => {
    const { data, error } = await manager.rpc("metric_technician_leaderboard", {
      p_start: range.startUtc,
      p_end: range.endExclusiveUtc,
      p_branch_id: null,
    });
    expect(error).toBeNull();
    const rows = data as Array<{
      technician_name: string;
      jobs_completed: number | string;
      total_amount_sen: number | string;
    }>;
    // Other test files add short-lived technicians, so check the four demo technicians are all listed
    // (zero-activity people included) instead of expecting that exact set.
    expect(rows.map((row) => row.technician_name)).toEqual(
      expect.arrayContaining(["Ali", "Bala", "John", "Yusoff"])
    );
    for (const row of rows) {
      const isAli = row.technician_name === "Ali";
      expect(Number(row.jobs_completed), row.technician_name).toBe(isAli ? keys.length : 0);
      expect(Number(row.total_amount_sen), row.technician_name).toBe(isAli ? amountOf(keys) : 0);
    }
  });

  it("buckets the week into Malaysia calendar days, zero-filled", async () => {
    const { data, error } = await manager.rpc("metric_daily_completions", {
      p_start: thisWeek.startUtc,
      p_end: thisWeek.endExclusiveUtc,
      p_branch_id: null,
    });
    expect(error).toBeNull();
    const days = (data as Array<{ day: string; jobs_completed: number | string; total_amount_sen: number | string }>).map(
      (row) => ({
        day: row.day,
        jobs: Number(row.jobs_completed),
        amount: Number(row.total_amount_sen),
      })
    );
    // Tuesday 23:59:59.999 stays on Tuesday and Thursday 00:00:00.000 starts Thursday, even though
    // both sit on the other side of the UTC day change.
    expect(days).toEqual([
      { day: "2031-03-03", jobs: 1, amount: amountOf(["B"]) },
      { day: "2031-03-04", jobs: 1, amount: amountOf(["C"]) },
      { day: "2031-03-05", jobs: 2, amount: amountOf(["D", "E"]) },
      { day: "2031-03-06", jobs: 1, amount: amountOf(["F"]) },
      { day: "2031-03-07", jobs: 0, amount: 0 },
      { day: "2031-03-08", jobs: 0, amount: 0 },
      { day: "2031-03-09", jobs: 1, amount: amountOf(["G"]) },
    ]);
  });

  it("gives the AI window the same answer as the dashboard for the same range", async () => {
    const { data: top, error: topError } = await manager.rpc("ai_top_technicians", {
      p_start: thisWeek.startUtc,
      p_end: thisWeek.endExclusiveUtc,
      p_branch_id: null,
      p_limit: 20,
    });
    expect(topError).toBeNull();
    expect(Number(top![0].total_completed)).toBe(6);
    expect(top![0].leaders.map((leader: { technicianName: string }) => leader.technicianName)).toEqual(["Ali"]);

    const { data: lastWeekJobs, error: jobsError } = await manager.rpc("ai_completed_jobs", {
      p_start: lastWeek.startUtc,
      p_end: lastWeek.endExclusiveUtc,
      p_technician_id: aliId,
      p_branch_id: null,
      p_limit: 20,
    });
    expect(jobsError).toBeNull();
    expect(Number(lastWeekJobs![0].total_count)).toBe(1);
    expect(Date.parse(lastWeekJobs![0].jobs[0].completedAt)).toBe(Date.parse(fixtures[0].at));
    expect(lastWeekJobs![0].jobs[0].finalAmountSen).toBe(amountOf(["A"]));
  });
});
