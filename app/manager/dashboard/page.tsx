import { requireRolePage } from "@/lib/auth/guard";
import { getScopedMetrics, type MetricsSelection } from "@/lib/queries/metrics";
import { listScopedBranches } from "@/lib/data/orders";
import { formatMyr } from "@/lib/domain/money";
import { competitionRanks } from "@/lib/domain/rank";
import { uuidSchema } from "@/lib/validation/schemas";
import {
  formatMalaysiaDate,
  parseLocalDateParam,
  resolveCustomDateRange,
  type PeriodKind,
} from "@/lib/domain/dates";
import {
  Card,
  EmptyState,
  PageHeader,
  Select,
} from "@/components/ui/primitives";
import Link from "next/link";
import { Fragment } from "react";
import { DashboardCharts } from "./dashboard-charts";
import { PeriodSync } from "./period-sync";

export const dynamic = "force-dynamic";

const PERIODS: Array<{ value: PeriodKind; label: string }> = [
  { value: "today", label: "Today" },
  { value: "this_week", label: "This week" },
  { value: "last_week", label: "Last week" },
  { value: "custom", label: "Custom range" },
];

function inclusiveEndLabel(endExclusiveUtc: string): string {
  return formatMalaysiaDate(new Date(Date.parse(endExclusiveUtc) - 1).toISOString());
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{
    period?: string;
    branch?: string;
    startDate?: string;
    endDate?: string;
  }>;
}) {
  const profile = await requireRolePage("manager");
  const params = await searchParams;
  const requestedBranch = params.branch || null;
  const validBranchId =
    requestedBranch && uuidSchema.safeParse(requestedBranch).success ? requestedBranch : null;
  const branchId =
    validBranchId && (profile.allBranches || profile.branchId === validBranchId)
      ? validBranchId
      : null;
  const branchError = requestedBranch && !branchId ? "Unknown or out-of-scope branch." : null;
  const hasCustomDates = Boolean(params.startDate && params.endDate);
  const requestedPeriod =
    PERIODS.find((p) => p.value === params.period)?.value ??
    (hasCustomDates ? "custom" : "this_week");

  let selection: MetricsSelection = { period: "this_week" };
  let rangeError: string | null = null;
  if (requestedPeriod === "custom") {
    try {
      if (!params.startDate || !params.endDate) {
        throw new Error("Choose both start and end dates for a custom range.");
      }
      const startDate = parseLocalDateParam(params.startDate);
      const endDate = parseLocalDateParam(params.endDate);
      // Validate before issuing any metric queries; the same helper is used by
      // the data layer, so the UI and query bounds cannot diverge.
      resolveCustomDateRange(startDate, endDate);
      selection = { period: "custom", startDate, endDate };
    } catch (error) {
      rangeError = error instanceof Error ? error.message : "Invalid custom range.";
    }
  } else {
    selection = { period: requestedPeriod };
  }

  const [metrics, branches] = await Promise.all([
    getScopedMetrics({ selection, branchId }),
    profile.allBranches ? listScopedBranches() : Promise.resolve([]),
  ]);

  const maxJobs = Math.max(1, ...metrics.leaderboard.map((row) => row.jobsCompleted));
  const ranks = competitionRanks(metrics.leaderboard.map((row) => row.jobsCompleted));
  const customStartDefault =
    params.startDate ??
    (selection.period === "custom"
      ? `${selection.startDate.year}-${String(selection.startDate.month).padStart(2, "0")}-${String(selection.startDate.day).padStart(2, "0")}`
      : "");
  const customEndDefault =
    params.endDate ??
    (selection.period === "custom"
      ? `${selection.endDate.year}-${String(selection.endDate.month).padStart(2, "0")}-${String(selection.endDate.day).padStart(2, "0")}`
      : "");
  const filterKey = `${requestedPeriod}|${customStartDefault}|${customEndDefault}|${branchId ?? ""}`;

  return (
    <div>
      <PageHeader
        eyebrow="Manager Portal"
        title="KPI Dashboard"
        description="Jobs Completed, Total Amount and Postpone / Reschedule per technician. A job counts on the day it was marked Job Done, Malaysia time."
      />

      <Card className="mb-4">
        {/* Keyed by the applied filter, so the fields show it again after a link such as "View last
            week" changes the page without a full reload (unkeyed, they keep the old choice). */}
        <Fragment key={filterKey}>
          <form method="get" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 lg:items-end">
            <div>
              <label htmlFor="period" className="mb-1 block text-xs font-medium text-slate-600">
                Period (weeks run Monday to Sunday)
              </label>
              <Select id="period" name="period" defaultValue={requestedPeriod}>
                {PERIODS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label htmlFor="startDate" className="mb-1 block text-xs font-medium text-slate-600">
                Custom start date
              </label>
              <input
                id="startDate"
                name="startDate"
                type="date"
                defaultValue={customStartDefault}
                className="min-h-11 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="endDate" className="mb-1 block text-xs font-medium text-slate-600">
                Custom end date
              </label>
              <input
                id="endDate"
                name="endDate"
                type="date"
                defaultValue={customEndDefault}
                className="min-h-11 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
              />
            </div>
            {profile.allBranches ? (
              <div>
                <label htmlFor="branch" className="mb-1 block text-xs font-medium text-slate-600">
                  Branch
                </label>
                <Select id="branch" name="branch" defaultValue={branchId ?? ""}>
                  <option value="">All branches</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              </div>
            ) : null}
            <button
              type="submit"
              className="min-h-11 rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
            >
              Apply
            </button>
          </form>
          <PeriodSync />
        </Fragment>
        <p className="mt-3 text-xs text-slate-500">
          {metrics.range.label}: {formatMalaysiaDate(metrics.range.startUtc)} –{" "}
          {inclusiveEndLabel(metrics.range.endExclusiveUtc)} (Malaysia time)
        </p>
        {rangeError ? (
          <p role="alert" className="mt-2 text-sm text-red-700">
            {rangeError} Showing This week instead. Custom ranges are limited to 90 days and cannot
            extend beyond tomorrow.
          </p>
        ) : null}
        {branchError ? (
          <p role="alert" className="mt-2 text-sm text-red-700">
            {branchError} Showing your permitted branch scope instead.
          </p>
        ) : null}
        <p className="mt-1 text-xs text-slate-500">
          A custom range includes both dates and can be up to 90 days.
        </p>
      </Card>

      {metrics.jobsCompleted === 0 && !rangeError ? (
        <EmptyPeriodHint period={selection.period} branchId={branchId} />
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard label="Jobs Completed" value={String(metrics.jobsCompleted)} />
        <KpiCard
          label="Total Amount"
          value={formatMyr(metrics.totalAmountSen)}
          detail="Final amounts of completed jobs, not money collected"
        />
        <KpiCard
          label="Postpone / Reschedule"
          value={String(metrics.rescheduleEvents)}
          detail={
            metrics.unassignedRescheduleEvents > 0
              ? `Times a visit was moved (${metrics.unassignedRescheduleEvents} before a technician was assigned)`
              : "Times a visit was moved, not distinct jobs"
          }
        />
        <KpiCard
          label="Waiting for review or closing"
          value={String(metrics.pendingReviews)}
          detail="Job Done or Reviewed, not yet closed. Not limited to the period."
        />
      </div>

      <Card className="mt-4">
        <h2 className="text-base font-semibold text-slate-900">Daily trend</h2>
        <p className="mt-1 text-xs text-slate-500">
          The same completed jobs as the cards above, by Malaysia calendar day.
        </p>
        <DashboardCharts daily={metrics.daily} />
      </Card>

      <Card className="mt-4">
        <h2 className="text-base font-semibold text-slate-900">Jobs completed per technician</h2>
        <p className="mt-1 text-xs text-slate-500">
          Ranked by Jobs Completed. Technicians with the same count share a rank, and technicians
          with no completed jobs are listed with zero.
        </p>
        {metrics.leaderboard.length === 0 ? (
          <div className="mt-4">
            <EmptyState
              title="No active technicians in this scope"
              detail="There are no technicians to include in the leaderboard."
            />
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Rank</th>
                  <th className="py-2 pr-3">Technician</th>
                  <th className="py-2 pr-3">Jobs Completed</th>
                  <th className="py-2 pr-3 text-right">Total Amount</th>
                  <th className="py-2 pr-3 text-right">Postpone / Reschedule</th>
                  <th className="py-2">Activity</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {metrics.leaderboard.map((row, index) => (
                  <tr key={row.technicianId}>
                    <td className="py-3 pr-3 tabular-nums text-slate-600">{ranks[index]}</td>
                    <td className="py-3 pr-3 font-medium text-slate-900">{row.technicianName}</td>
                    <td className="py-3 pr-3 tabular-nums">{row.jobsCompleted}</td>
                    <td className="py-3 pr-3 text-right tabular-nums">
                      {formatMyr(row.totalAmountSen)}
                    </td>
                    <td className="py-3 pr-3 text-right tabular-nums">{row.rescheduleEvents}</td>
                    <td className="py-3">
                      <div
                        className="h-2.5 rounded-full bg-blue-600"
                        style={{
                          width: `${Math.max((row.jobsCompleted / maxJobs) * 100, row.jobsCompleted > 0 ? 6 : 0)}%`,
                        }}
                        role="img"
                        aria-label={`${row.technicianName}: ${row.jobsCompleted} completed jobs`}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

/** Tells the manager why the cards are zero and offers the period that has data. */
function EmptyPeriodHint({ period, branchId }: { period: PeriodKind; branchId: string | null }) {
  const branchQuery = branchId ? `&branch=${branchId}` : "";
  const text =
    period === "today"
      ? "No jobs completed today yet."
      : period === "this_week"
        ? "No jobs completed this week yet."
        : "No jobs were completed in this period.";
  const next =
    period === "today"
      ? { href: `/manager/dashboard?period=this_week${branchQuery}`, label: "View this week" }
      : period === "this_week"
        ? { href: `/manager/dashboard?period=last_week${branchQuery}`, label: "View last week" }
        : null;
  return (
    <div
      className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900"
      role="status"
    >
      <span>{text}</span>
      {next ? (
        <Link href={next.href} className="font-medium text-blue-800 underline underline-offset-2">
          {next.label}
        </Link>
      ) : null}
    </div>
  );
}

function KpiCard({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <Card>
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-2 text-2xl font-semibold tabular-nums text-slate-900">{value}</p>
      {detail ? <p className="mt-1 text-xs text-slate-500">{detail}</p> : null}
    </Card>
  );
}