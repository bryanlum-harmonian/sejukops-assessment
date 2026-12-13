import Link from "next/link";
import { requireRolePage } from "@/lib/auth/guard";
import { listReviewQueue, listScopedBranches, listUnreadManagerNotifications } from "@/lib/data/orders";
import {
  Card,
  EmptyState,
  Input,
  PageHeader,
  Select,
  StatusBadge,
  Button,
} from "@/components/ui/primitives";
import {
  formatMalaysiaDateTime,
  parseLocalDateParam,
  resolveCustomDateRange,
} from "@/lib/domain/dates";
import { formatMyr } from "@/lib/domain/money";
import { ORDER_STATUS_LABELS } from "@/lib/domain/state-machine";
import { MarkReadButton } from "./mark-read-button";
import { flagTitle } from "@/lib/domain/flags";

export const dynamic = "force-dynamic";

interface SearchParams {
  branch?: string;
  startDate?: string;
  endDate?: string;
  page?: string;
}

const PAGE_SIZE = 25;

export default async function ManagerReviewPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const profile = await requireRolePage("manager");
  const params = await searchParams;
  // Validate against the actual scoped branch set. Branch-scoped managers can
  // safely use their own branch in a saved URL even without a visible selector.
  const branches = await listScopedBranches();
  const requestedBranch = params.branch || null;
  const branchId =
    requestedBranch && branches.some((branch) => branch.id === requestedBranch)
      ? requestedBranch
      : null;
  const branchError = requestedBranch && !branchId ? "Unknown or out-of-scope branch." : null;

  let startUtc: string | null = null;
  let endExclusiveUtc: string | null = null;
  let rangeError: string | null = null;
  if (params.startDate || params.endDate) {
    try {
      if (!params.startDate || !params.endDate) {
        throw new Error("Choose both start and end dates.");
      }
      const range = resolveCustomDateRange(
        parseLocalDateParam(params.startDate),
        parseLocalDateParam(params.endDate)
      );
      startUtc = range.startUtc;
      endExclusiveUtc = range.endExclusiveUtc;
    } catch (error) {
      rangeError = error instanceof Error ? error.message : "Invalid custom range.";
    }
  }

  const rawPage = params.page ?? "1";
  const parsedPage = /^[1-9]\d*$/.test(rawPage) ? Number(rawPage) : 1;
  const requestedPage = Math.min(Number.isSafeInteger(parsedPage) ? parsedPage : 1, 1_000_000);
  // Invalid filters fall back to the permitted, unfiltered queue. Keep page
  // navigation usable and clamp stale pages to the authoritative count below.
  const effectivePage = requestedPage;
  const firstPass = await listReviewQueue({
    branchId,
    startUtc,
    endExclusiveUtc,
    limit: PAGE_SIZE,
    offset: (effectivePage - 1) * PAGE_SIZE,
  });
  const totalPages = Math.max(Math.ceil(firstPass.total / PAGE_SIZE), 1);
  const currentPage = Math.min(effectivePage, totalPages);
  const { rows: queue, total, summary } =
    currentPage === effectivePage
      ? firstPass
      : await listReviewQueue({
          branchId,
          startUtc,
          endExclusiveUtc,
          limit: PAGE_SIZE,
          offset: (currentPage - 1) * PAGE_SIZE,
        });
  const { rows: unread, total: unreadTotal } = await listUnreadManagerNotifications(10);
  // Keep invalid filters out of pagination links while retaining the fallback
  // query and its visible error.
  const effectiveParams: SearchParams = {
    branch: branchId ?? undefined,
    startDate: startUtc && endExclusiveUtc ? params.startDate : undefined,
    endDate: startUtc && endExclusiveUtc ? params.endDate : undefined,
  };

  return (
    <div>
      <PageHeader
        eyebrow="Manager Portal"
        title="Review queue"
        description="Jobs marked Job Done, waiting for your review and then closing."
      />

      <Card className="mb-4">
        <form method="get" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 lg:items-end">
          {profile.allBranches ? (
            <div>
              <label htmlFor="branch" className="mb-1 block text-xs font-medium text-slate-600">
                Branch
              </label>
              <Select id="branch" name="branch" defaultValue={branchId ?? ""}>
                <option value="">All branches</option>
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          <div>
            <label htmlFor="startDate" className="mb-1 block text-xs font-medium text-slate-600">
              Completed from (Malaysia)
            </label>
            <Input
              id="startDate"
              name="startDate"
              type="date"
              defaultValue={params.startDate ?? ""}
            />
          </div>
          <div>
            <label htmlFor="endDate" className="mb-1 block text-xs font-medium text-slate-600">
              Completed to (Malaysia)
            </label>
            <Input id="endDate" name="endDate" type="date" defaultValue={params.endDate ?? ""} />
          </div>
          <div className="flex items-end gap-2">
            <Button type="submit" className="flex-1">
              Filter
            </Button>
            <Link href="/manager/review" className="flex-1">
              <Button type="button" variant="secondary" className="w-full">
                Reset
              </Button>
            </Link>
          </div>
        </form>
        <p className="mt-3 text-xs text-slate-500">
          Completion dates are inclusive Malaysia calendar days; maximum 90 days.
        </p>
        {rangeError ? (
          <p role="alert" className="mt-2 text-sm text-red-700">
            {rangeError} Showing results without a date filter.
          </p>
        ) : null}
        {branchError ? (
          <p role="alert" className="mt-2 text-sm text-red-700">
            {branchError} Showing your permitted branch scope instead.
          </p>
        ) : null}
      </Card>

      {unread.length > 0 ? (
        <Card className="mb-4 border-blue-200 bg-blue-50">
          <h2 className="text-sm font-semibold text-blue-900">
            {unreadTotal} unread completion alert{unreadTotal === 1 ? "" : "s"}
            {unreadTotal > unread.length ? ` (newest ${unread.length} shown)` : ""}
          </h2>
          <ul className="mt-2 space-y-2">
            {unread.map((notification) => (
              <li
                key={notification.id}
                className="flex flex-wrap items-center justify-between gap-2 text-sm"
              >
                <Link
                  href={`/manager/review/${notification.order_id}`}
                  className="text-blue-800 underline"
                >
                  {notification.message_text}
                </Link>
                <MarkReadButton notificationId={notification.id} />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-600" aria-live="polite">
        <span>
          {total} open job{total === 1 ? "" : "s"}
        </span>
        <span>{summary.awaitingReview} awaiting review</span>
        <span>{summary.awaitingClosure} awaiting closure</span>
      </div>

      {queue.length === 0 ? (
        <EmptyState
          title="No jobs waiting for review or closure"
          detail="Completed jobs will appear here, or adjust the filters above."
        />
      ) : (
        <>
          <ul className="space-y-3">
            {queue.map((item) => (
              <li key={item.order.id}>
                <Link href={`/manager/review/${item.order.id}`} className="block">
                  <Card className="transition active:bg-slate-50">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="font-semibold text-blue-700">
                          {item.order.order_no}
                          {item.unread ? (
                            <span className="ml-2 rounded-full bg-blue-600 px-2 py-0.5 text-xs text-white">
                              New
                            </span>
                          ) : null}
                        </p>
                        <p className="text-sm font-medium text-slate-900">
                          {item.order.customer_name}
                        </p>
                      </div>
                      <StatusBadge
                        status={item.order.status}
                        label={ORDER_STATUS_LABELS[item.order.status]}
                      />
                    </div>
                    <p className="mt-2 text-sm text-slate-700">
                      {item.serviceType} · {item.technicianName} · {formatMyr(item.finalAmountSen)}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      Completed {formatMalaysiaDateTime(item.completedAt)}
                    </p>
                    {item.flags.length > 0 ? (
                      <p className="mt-2 text-xs font-medium text-amber-800">
                        {item.flags.map((f) => flagTitle(f.rule_code)).join(" · ")}
                      </p>
                    ) : null}
                  </Card>
                </Link>
              </li>
            ))}
          </ul>
          <nav aria-label="Pagination" className="mt-4 flex items-center justify-between text-sm">
            <span className="text-slate-600">
              Page {currentPage} of {totalPages}
            </span>
            <div className="flex gap-2">
              {currentPage > 1 ? (
                <Link href={buildReviewHref(effectiveParams, currentPage - 1)}>
                  <Button variant="secondary">Previous</Button>
                </Link>
              ) : null}
              {currentPage < totalPages ? (
                <Link href={buildReviewHref(effectiveParams, currentPage + 1)}>
                  <Button variant="secondary">Next</Button>
                </Link>
              ) : null}
            </div>
          </nav>
        </>
      )}
    </div>
  );
}

function buildReviewHref(params: SearchParams, page: number): string {
  const query = new URLSearchParams();
  if (params.branch) query.set("branch", params.branch);
  if (params.startDate) query.set("startDate", params.startDate);
  if (params.endDate) query.set("endDate", params.endDate);
  query.set("page", String(page));
  return `/manager/review?${query.toString()}`;
}
