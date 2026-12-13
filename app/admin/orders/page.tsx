import Link from "next/link";
import { requireRolePage } from "@/lib/auth/guard";
import { searchOrders, listScopedBranches } from "@/lib/data/orders";
import {
  Button,
  Card,
  EmptyState,
  Input,
  PageHeader,
  Select,
  StatusBadge,
} from "@/components/ui/primitives";
import {
  formatMalaysiaDateTime,
  parseLocalDateParam,
  resolveCustomDateRange,
} from "@/lib/domain/dates";
import { formatMyr } from "@/lib/domain/money";
import { ORDER_STATUS_LABELS, type OrderStatus } from "@/lib/domain/state-machine";
import { uuidSchema } from "@/lib/validation/schemas";

export const dynamic = "force-dynamic";

interface SearchParams {
  status?: string;
  branch?: string;
  search?: string;
  startDate?: string;
  endDate?: string;
  page?: string;
}

const PAGE_SIZE = 25;

export default async function AdminOrdersPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  await requireRolePage("admin");
  const params = await searchParams;
  const rawPage = params.page ?? "1";
  const parsedPage = /^[1-9]\d*$/.test(rawPage) ? Number(rawPage) : 1;
  const page = Math.min(Number.isSafeInteger(parsedPage) ? parsedPage : 1, 1_000_000);
  const status =
    // Own keys only: "?status=constructor" must not pass as a status.
    params.status && Object.hasOwn(ORDER_STATUS_LABELS, params.status)
      ? (params.status as OrderStatus)
      : null;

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

  const branches = await listScopedBranches();
  const requestedBranch = params.branch || null;
  const parsedBranch = requestedBranch ? uuidSchema.safeParse(requestedBranch) : null;
  const branchId =
    requestedBranch &&
    parsedBranch?.success &&
    branches.some((branch) => branch.id === requestedBranch)
      ? requestedBranch
      : null;
  const branchError = requestedBranch && !branchId ? "Unknown or out-of-scope branch." : null;
  // Pagination links carry only validated values. An invalid filter remains
  // visible in the error message but cannot poison subsequent pages.
  const effectiveParams: SearchParams = {
    status: status ?? undefined,
    branch: branchId ?? undefined,
    search: params.search || undefined,
    startDate: startUtc && endExclusiveUtc ? params.startDate : undefined,
    endDate: startUtc && endExclusiveUtc ? params.endDate : undefined,
  };

  // Invalid filters fall back to the permitted, unfiltered query. Keep the
  // requested page usable (clamped below) so fallback results are not capped
  // at the first page when a filter error is present.
  const effectivePage = page;
  const firstPass = await searchOrders({
    status,
    branchId,
    search: params.search || null,
    startUtc,
    endExclusiveUtc,
    limit: PAGE_SIZE,
    offset: (effectivePage - 1) * PAGE_SIZE,
  });
  const totalPages = Math.max(Math.ceil(firstPass.total / PAGE_SIZE), 1);
  const currentPage = Math.min(effectivePage, totalPages);
  const { rows, total } =
    currentPage === effectivePage
      ? firstPass
      : await searchOrders({
          status,
          branchId,
          search: params.search || null,
          startUtc,
          endExclusiveUtc,
          limit: PAGE_SIZE,
          offset: (currentPage - 1) * PAGE_SIZE,
        });

  return (
    <div>
      <PageHeader
        eyebrow="Admin Portal"
        title="Orders"
        description="Create, assign and track service orders in your scope."
        action={
          <Link href="/admin/orders/new">
            <Button>Create order</Button>
          </Link>
        }
      />

      <Card className="mb-4">
        <form method="get" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="lg:col-span-2">
            <label htmlFor="search" className="mb-1 block text-xs font-medium text-slate-600">
              Search order or customer
            </label>
            <Input
              id="search"
              name="search"
              defaultValue={params.search ?? ""}
              placeholder="ORDER1234 or name"
            />
          </div>
          <div>
            <label htmlFor="status" className="mb-1 block text-xs font-medium text-slate-600">
              Status
            </label>
            <Select id="status" name="status" defaultValue={params.status ?? ""}>
              <option value="">All statuses</option>
              {Object.entries(ORDER_STATUS_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </div>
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
          <div>
            <label htmlFor="startDate" className="mb-1 block text-xs font-medium text-slate-600">
              Created from (Malaysia)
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
              Created to (Malaysia)
            </label>
            <Input id="endDate" name="endDate" type="date" defaultValue={params.endDate ?? ""} />
          </div>
          <div className="flex items-end gap-2">
            <Button type="submit" className="flex-1">
              Filter
            </Button>
            <Link href="/admin/orders" className="flex-1">
              <Button type="button" variant="secondary" className="w-full">
                Reset
              </Button>
            </Link>
          </div>
        </form>
        <p className="mt-3 text-xs text-slate-500">
          Created dates are inclusive Malaysia calendar days; maximum 90 days.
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

      <p className="mb-2 text-sm text-slate-600" aria-live="polite">
        {total} order{total === 1 ? "" : "s"} found
      </p>

      {rows.length === 0 ? (
        <EmptyState
          title="No orders match these filters"
          detail="Reset filters or create a new order."
        />
      ) : (
        <>
          <div className="hidden overflow-hidden rounded-lg border border-slate-200 bg-white md:block">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Order No</th>
                  <th className="px-4 py-3">Customer Name</th>
                  <th className="px-4 py-3">Service Type</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Assigned Technician</th>
                  <th className="px-4 py-3 text-right">Quoted Price</th>
                  <th className="px-4 py-3">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <Link
                        href={`/admin/orders/${row.id}`}
                        className="font-medium text-blue-700 hover:underline"
                      >
                        {row.order_no}
                      </Link>
                      <p className="text-xs text-slate-500">{row.branch_name}</p>
                    </td>
                    <td className="px-4 py-3">{row.customer_name}</td>
                    <td className="px-4 py-3">{row.service_type}</td>
                    <td className="px-4 py-3">
                      <StatusBadge status={row.status} label={ORDER_STATUS_LABELS[row.status]} />
                    </td>
                    <td className="px-4 py-3">{row.assigned_technician_name ?? "Not assigned yet"}</td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      {formatMyr(row.quoted_price_sen)}
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      {formatMalaysiaDateTime(row.created_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="space-y-3 md:hidden">
            {rows.map((row) => (
              <Link key={row.id} href={`/admin/orders/${row.id}`} className="block">
                <Card className="active:bg-slate-50">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-medium text-blue-700">{row.order_no}</p>
                      <p className="text-sm text-slate-800">{row.customer_name}</p>
                    </div>
                    <StatusBadge status={row.status} label={ORDER_STATUS_LABELS[row.status]} />
                  </div>
                  <p className="mt-2 text-sm text-slate-600">
                    {row.service_type} · {row.branch_name}
                  </p>
                  <p className="mt-1 text-sm text-slate-600">
                    {row.assigned_technician_name ?? "Not assigned yet"} ·{" "}
                    {formatMyr(row.quoted_price_sen)}
                  </p>
                </Card>
              </Link>
            ))}
          </div>

          <nav aria-label="Pagination" className="mt-4 flex items-center justify-between text-sm">
            <span className="text-slate-600">
              Page {currentPage} of {totalPages}
            </span>
            <div className="flex gap-2">
              {currentPage > 1 ? (
                <Link href={buildPageHref(effectiveParams, currentPage - 1)}>
                  <Button variant="secondary">Previous</Button>
                </Link>
              ) : null}
              {currentPage < totalPages ? (
                <Link href={buildPageHref(effectiveParams, currentPage + 1)}>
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

function buildPageHref(params: SearchParams, page: number): string {
  const query = new URLSearchParams();
  if (params.status) query.set("status", params.status);
  if (params.branch) query.set("branch", params.branch);
  if (params.search) query.set("search", params.search);
  if (params.startDate) query.set("startDate", params.startDate);
  if (params.endDate) query.set("endDate", params.endDate);
  query.set("page", String(page));
  return `/admin/orders?${query.toString()}`;
}
