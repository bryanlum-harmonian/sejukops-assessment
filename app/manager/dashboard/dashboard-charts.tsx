"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatMyr } from "@/lib/domain/money";

interface DailyPoint {
  day: string;
  jobsCompleted: number;
  totalAmountSen: number;
}

function labelFor(day: string): string {
  return new Intl.DateTimeFormat("en-MY", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
  }).format(new Date(`${day}T00:00:00Z`));
}

function countTooltip(value: unknown): [string, string] {
  return ["Completed jobs", String(value ?? 0)];
}

function moneyTooltip(value: unknown): [string, string] {
  return ["Completed job value", formatMyr(Number(value ?? 0))];
}

export function DashboardCharts({ daily }: { daily: DailyPoint[] }) {
  const data = daily.map((point) => ({
    ...point,
    label: labelFor(point.day),
  }));
  const hasJobs = data.some((point) => point.jobsCompleted > 0);
  return (
    <div className="mt-4">
      {!hasJobs ? (
        <p className="mb-3 text-sm text-slate-500">
          No completed jobs in this range. The values below are zero, not missing data.
        </p>
      ) : null}
      <div className="grid gap-4 xl:grid-cols-2">
        <figure>
        <figcaption className="text-sm font-medium text-slate-800">
          Jobs Completed by day
        </figcaption>
        <div className="mt-2 h-64" role="img" aria-label="Bar chart of completed jobs per Malaysia calendar day">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" />
              <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
              <Tooltip formatter={countTooltip} />
              <Bar dataKey="jobsCompleted" name="Completed jobs" fill="#1d4ed8" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <details className="mt-2 text-xs text-slate-600">
          <summary className="cursor-pointer">Show chart data table</summary>
          <div className="mt-2 max-h-48 overflow-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-slate-200">
                  <th className="py-1 pr-2">Date</th>
                  <th className="py-1 text-right">Jobs</th>
                </tr>
              </thead>
              <tbody>
                {data.map((point) => (
                  <tr key={point.day} className="border-b border-slate-100">
                    <td className="py-1 pr-2">{point.label}</td>
                    <td className="py-1 text-right tabular-nums">{point.jobsCompleted}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </figure>

        <figure>
        <figcaption className="text-sm font-medium text-slate-800">
          Total Amount by day
        </figcaption>
        <div className="mt-2 h-64" role="img" aria-label="Line chart of completed job value per Malaysia calendar day">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" />
              <YAxis
                tick={{ fontSize: 11 }}
                tickFormatter={(value: number) => `RM${Math.round(value / 100)}`}
              />
              <Tooltip formatter={moneyTooltip} />
              <Line
                type="monotone"
                dataKey="totalAmountSen"
                name="Completed job value"
                stroke="#0f766e"
                strokeWidth={2}
                dot={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <p className="mt-2 text-xs text-slate-500">
          Completed service value, not collected revenue.
        </p>
        <details className="mt-2 text-xs text-slate-600">
          <summary className="cursor-pointer">Show value data table</summary>
          <div className="mt-2 max-h-48 overflow-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-slate-200">
                  <th className="py-1 pr-2">Date</th>
                  <th className="py-1 text-right">Total Amount</th>
                </tr>
              </thead>
              <tbody>
                {data.map((point) => (
                  <tr key={point.day} className="border-b border-slate-100">
                    <td className="py-1 pr-2">{point.label}</td>
                    <td className="py-1 text-right tabular-nums">
                      {formatMyr(point.totalAmountSen)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </figure>
      </div>
    </div>
  );
}