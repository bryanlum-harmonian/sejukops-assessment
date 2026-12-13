import Link from "next/link";
import { requireRolePage } from "@/lib/auth/guard";
import { listTechnicianJobs } from "@/lib/data/orders";
import {
  Card,
  EmptyState,
  PageHeader,
  StatusBadge,
} from "@/components/ui/primitives";
import { ORDER_STATUS_LABELS } from "@/lib/domain/state-machine";
import { formatMalaysiaDateTime } from "@/lib/domain/dates";
import { formatMyr } from "@/lib/domain/money";

export const dynamic = "force-dynamic";

export default async function TechnicianJobsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  await requireRolePage("technician");
  const { tab } = await searchParams;
  const { active, completed, completedTotal } = await listTechnicianJobs();
  const showCompleted = tab === "completed";
  const jobs = showCompleted ? completed : active;
  const completedHidden = completedTotal - completed.length;

  return (
    <div>
      <PageHeader
        eyebrow="Technician Portal"
        title="My Jobs"
        description="Jobs assigned to you. Work in progress comes first, then the next appointment."
      />

      <div role="tablist" aria-label="Job status" className="mb-4 grid grid-cols-2 gap-2 rounded-lg bg-slate-200 p-1">
        <TabLink href="/technician/jobs" active={!showCompleted} label={`Active (${active.length})`} />
        <TabLink
          href="/technician/jobs?tab=completed"
          active={showCompleted}
          label={`Completed (${completedTotal})`}
        />
      </div>
      {showCompleted && completedHidden > 0 ? (
        <p className="mb-3 text-xs text-slate-500" role="status">
          Showing your {completed.length} most recent completed jobs ({completedHidden} older not
          shown).
        </p>
      ) : null}

      {jobs.length === 0 ? (
        <EmptyState
          title={showCompleted ? "No completed jobs yet" : "No active jobs"}
          detail={
            showCompleted
              ? "Jobs you mark Job Done will appear here."
              : "New assignments from your admin will appear here."
          }
        />
      ) : (
        <ul className="space-y-3">
          {jobs.map((job) => (
            <li key={job.id}>
              <Link href={`/technician/jobs/${job.id}`} className="block">
                <Card className="transition active:bg-slate-50">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-blue-700">{job.order_no}</p>
                      <p className="text-sm font-medium text-slate-900">{job.customer_name}</p>
                    </div>
                    <StatusBadge status={job.status} label={ORDER_STATUS_LABELS[job.status]} />
                  </div>
                  <p className="mt-2 text-sm text-slate-700">
                    {job.serviceTypeName} · Quoted {formatMyr(job.quoted_price_sen)}
                  </p>
                  <p className="mt-1 line-clamp-2 text-sm text-slate-600">{job.service_address}</p>
                  <p className="mt-2 text-xs text-slate-500">
                    {job.scheduled_at
                      ? `Appointment ${formatMalaysiaDateTime(job.scheduled_at)}`
                      : `Updated ${formatMalaysiaDateTime(job.updated_at)}`}
                  </p>
                </Card>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TabLink({ href, active, label }: { href: string; active: boolean; label: string }) {
  return (
    <Link
      href={href}
      role="tab"
      aria-selected={active}
      className={`flex min-h-11 items-center justify-center rounded-md text-sm ${
        active ? "bg-white font-semibold text-slate-900 shadow-sm" : "text-slate-600"
      }`}
    >
      {label}
    </Link>
  );
}