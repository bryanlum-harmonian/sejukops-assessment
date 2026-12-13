import { callRpc } from "../data/rpc";
import { createSupabaseServerClient } from "../supabase/server";
import { requireProfile } from "../auth/session";
import { DomainError, type TechnicianMetric } from "../domain/types";
import {
  resolveCustomDateRange,
  resolveDateRange,
  type DateRange,
  type LocalDateInput,
  type PeriodKind,
} from "../domain/dates";
import type {
  DailyCompletionRow,
  LeaderboardRow,
  RescheduleSummaryRow,
} from "../supabase/database.types";

/**
 * Dashboard and AI share these helpers so their numbers cannot diverge.
 * All aggregates are computed in Postgres over the scoped completion table.
 */

export interface ScopedMetrics {
  range: DateRange;
  jobsCompleted: number;
  totalAmountSen: number;
  leaderboard: TechnicianMetric[];
  daily: Array<{ day: string; jobsCompleted: number; totalAmountSen: number }>;
  pendingReviews: number;
  rescheduleEvents: number;
  unassignedRescheduleEvents: number;
}

export type MetricsSelection =
  | { period: Exclude<PeriodKind, "custom"> }
  | { period: "custom"; startDate: LocalDateInput; endDate: LocalDateInput };

export async function getScopedMetrics(params: {
  selection: MetricsSelection;
  now?: Date;
  branchId?: string | null;
}): Promise<ScopedMetrics> {
  const profile = await requireProfile();
  if (profile.role !== "manager" && profile.role !== "admin") {
    throw new DomainError("FORBIDDEN", "Metrics are restricted to managers and admins.");
  }
  const branchId = params.branchId ?? null;
  if (branchId && !profile.allBranches && profile.branchId !== branchId) {
    throw new DomainError("FORBIDDEN", "That branch is outside your scope.");
  }

  const range =
    params.selection.period === "custom"
      ? resolveCustomDateRange(params.selection.startDate, params.selection.endDate, params.now)
      : resolveDateRange(params.selection.period, params.now);
  const [
    jobsCompleted,
    totalAmountSen,
    leaderboardRows,
    dailyRows,
    pendingReviews,
    rescheduleSummary,
  ] = await Promise.all([
    callRpc("metric_completed_jobs", {
      p_start: range.startUtc,
      p_end: range.endExclusiveUtc,
      p_branch_id: branchId,
    }),
    callRpc("metric_completed_amount_sen", {
      p_start: range.startUtc,
      p_end: range.endExclusiveUtc,
      p_branch_id: branchId,
    }),
    callRpc("metric_technician_leaderboard", {
      p_start: range.startUtc,
      p_end: range.endExclusiveUtc,
      p_branch_id: branchId,
    }),
    callRpc("metric_daily_completions", {
      p_start: range.startUtc,
      p_end: range.endExclusiveUtc,
      p_branch_id: branchId,
    }),
    profile.role === "manager" ? getPendingReviewCount(branchId) : Promise.resolve(0),
    callRpc("metric_reschedule_summary", {
      p_start: range.startUtc,
      p_end: range.endExclusiveUtc,
      p_branch_id: branchId,
    }),
  ]);

  return {
    range,
    jobsCompleted: Number(jobsCompleted),
    totalAmountSen: Number(totalAmountSen),
    leaderboard: (leaderboardRows as LeaderboardRow[]).map((row) => ({
      technicianId: row.technician_id,
      technicianName: row.technician_name,
      jobsCompleted: Number(row.jobs_completed),
      totalAmountSen: Number(row.total_amount_sen),
      rescheduleEvents: Number(row.reschedule_events),
    })),
    daily: (dailyRows as DailyCompletionRow[]).map((row) => ({
      day: row.day,
      jobsCompleted: Number(row.jobs_completed),
      totalAmountSen: Number(row.total_amount_sen),
    })),
    pendingReviews,
    rescheduleEvents: Number((rescheduleSummary as RescheduleSummaryRow[])[0]?.total_events ?? 0),
    unassignedRescheduleEvents: Number(
      (rescheduleSummary as RescheduleSummaryRow[])[0]?.unassigned_events ?? 0
    ),
  };
}

export async function getPendingReviewCount(branchId?: string | null): Promise<number> {
  const profile = await requireProfile("manager");
  const supabase = await createSupabaseServerClient();
  let query = supabase
    .from("orders")
    .select("id", { count: "exact", head: true })
    .in("status", ["job_done", "reviewed"]);
  const scopedBranch = branchId ?? (profile.allBranches ? null : profile.branchId);
  if (scopedBranch) query = query.eq("branch_id", scopedBranch);
  const { count, error } = await query;
  if (error) throw error;
  return count ?? 0;
}