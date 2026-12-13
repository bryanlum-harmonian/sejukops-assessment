import type { SupabaseClient } from "@supabase/supabase-js";
import { callRpc, queryOptional, queryRows } from "./rpc";
import { createSupabaseServerClient } from "../supabase/server";
import { mapRpcError, requireProfile, type SessionProfile } from "../auth/session";
import { DomainError, type OrderStatus } from "../domain/types";
import type {
  AttachmentRow,
  CompletionRow,
  Database,
  EventRow,
  FlagRow,
  NotificationRow,
  OrderRow,
  WhatsappDeliveryStatusRow,
  OrderSearchRow,
  PaymentRow,
  ReviewRow,
  TechnicianDirectoryRow,
} from "../supabase/database.types";
import {
  assignOrderSchema,
  closeOrderSchema,
  completeOrderSchema,
  createOrderSchema,
  registerAttachmentSchema,
  rescheduleSchema,
  reviewOrderSchema,
  startOrderSchema,
  technicianContactSchema,
  uuidSchema,
} from "../validation/schemas";
import { parseMyrToSen } from "../domain/money";
import { selectMany } from "../supabase/typed-select";

export interface OrderDetail {
  order: OrderRow;
  serviceType: string;
  branchName: string;
  technicianName: string | null;
  creatorName: string;
  completion: CompletionRow | null;
  payment: PaymentRow | null;
  attachments: AttachmentRow[];
  review: ReviewRow | null;
  events: Array<EventRow & { actorName: string }>;
  flags: FlagRow[];
  notifications: NotificationRow[];
  whatsappDeliveries: WhatsappDeliveryStatusRow[];
}

function latestDelivery(
  deliveries: WhatsappDeliveryStatusRow[],
  notificationId: string
) {
  return (
    deliveries.find((delivery) => delivery.notification_id === notificationId) ?? null
  );
}

export async function listActiveBranches() {
  const supabase = await createSupabaseServerClient();
  return selectMany<{ id: string; code: string; name: string }>(
    supabase.from("branches").select("id, code, name").eq("active", true).order("name")
  );
}

/** Branches the authenticated admin/manager may actually filter/query. */
export async function listScopedBranches(): Promise<
  Array<{ id: string; code: string; name: string }>
> {
  return callRpc("list_scoped_branches", {});
}

export async function listActiveServiceTypes() {
  const supabase = await createSupabaseServerClient();
  return selectMany<{ id: string; name: string }>(
    supabase.from("service_types").select("id, name").eq("active", true).order("name")
  );
}

export async function listTechnicians(): Promise<TechnicianDirectoryRow[]> {
  return callRpc("list_technicians", {});
}

export async function updateTechnicianContact(input: unknown): Promise<void> {
  const parsed = technicianContactSchema.safeParse(input);
  if (!parsed.success) {
    throw new DomainError("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid contact.");
  }
  await callRpc("update_technician_contact", {
    p_technician_id: parsed.data.technicianId,
    p_contact_phone: parsed.data.contactPhone || null,
  });
}

interface OrderSearchParams {
  status?: OrderStatus | null;
  branchId?: string | null;
  search?: string | null;
  startUtc?: string | null;
  endExclusiveUtc?: string | null;
  limit?: number;
  offset?: number;
}

type ScopedClient = Pick<SupabaseClient<Database>, "from" | "rpc">;

/** Directly testable admin search with the same request-scoped RLS client. */
export async function queryOrders(
  supabase: ScopedClient,
  params: OrderSearchParams
): Promise<{ rows: OrderSearchRow[]; total: number }> {
  const offset = params.offset ?? 0;
  const { data, error } = await supabase.rpc("search_orders", {
    p_status: params.status ?? null,
    p_branch_id: params.branchId ?? null,
    p_search: params.search ?? null,
    p_limit: params.limit ?? 25,
    p_offset: offset,
    p_start: params.startUtc ?? null,
    p_end: params.endExclusiveUtc ?? null,
  });
  if (error) throw mapRpcError(error);
  const rows = (data ?? []) as OrderSearchRow[];
  if (rows.length === 0 && offset > 0) {
    // The RPC attaches the authoritative total to each returned row. Recover
    // it when a stale/out-of-range page has no rows so the UI can clamp instead
    // of falsely reporting that no orders match.
    const firstPage = await queryOrders(supabase, { ...params, limit: 1, offset: 0 });
    return { rows, total: firstPage.total };
  }
  return { rows, total: rows[0]?.total_count ?? 0 };
}

export async function searchOrders(
  params: OrderSearchParams
): Promise<{ rows: OrderSearchRow[]; total: number }> {
  const supabase = await createSupabaseServerClient();
  return queryOrders(supabase, params);
}

export async function createOrder(input: unknown): Promise<OrderRow> {
  const parsed = createOrderSchema.safeParse(input);
  if (!parsed.success) {
    throw new DomainError("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid order.");
  }
  const data = parsed.data;
  return callRpc("create_order", {
    p_customer_name: data.customerName,
    p_customer_phone: data.customerPhone,
    p_service_address: data.serviceAddress,
    p_problem_description: data.problemDescription,
    p_service_type_id: data.serviceTypeId,
    p_quoted_price_sen: parseMyrToSen(data.quotedPrice),
    p_assigned_technician_id: data.assignedTechnicianId ?? null,
    p_admin_notes: data.adminNotes ?? null,
    p_branch_id: data.branchId ?? null,
    p_scheduled_at: data.scheduledAt ?? null,
  });
}

export async function assignOrder(input: unknown): Promise<OrderRow> {
  const parsed = assignOrderSchema.safeParse(input);
  if (!parsed.success) {
    throw new DomainError("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid assignment.");
  }
  return callRpc("assign_order", {
    p_order_id: parsed.data.orderId,
    p_technician_id: parsed.data.technicianId,
    p_expected_version: parsed.data.expectedVersion,
  });
}

export async function startOrder(input: unknown): Promise<OrderRow> {
  const parsed = startOrderSchema.safeParse(input);
  if (!parsed.success) {
    throw new DomainError("VALIDATION", "Invalid start request.");
  }
  return callRpc("start_order", {
    p_order_id: parsed.data.orderId,
    p_expected_version: parsed.data.expectedVersion,
  });
}

export async function completeOrder(input: unknown): Promise<CompletionRow> {
  const parsed = completeOrderSchema.safeParse(input);
  if (!parsed.success) {
    throw new DomainError("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid completion.");
  }
  return callRpc("complete_order_with_payment", {
    p_order_id: parsed.data.orderId,
    p_expected_version: parsed.data.expectedVersion,
    p_work_done: parsed.data.workDone,
    p_extra_charges_sen: parseMyrToSen(parsed.data.extraCharges),
    p_remarks: parsed.data.remarks ?? null,
    p_payment_amount_sen: parsed.data.paymentAmount
      ? parseMyrToSen(parsed.data.paymentAmount)
      : null,
    p_payment_method: parsed.data.paymentAmount ? (parsed.data.paymentMethod ?? null) : null,
    p_receipt_attachment_id:
      parsed.data.paymentAmount && parsed.data.receiptAttachmentId
        ? parsed.data.receiptAttachmentId
        : null,
  });
}

export async function reviewOrder(input: unknown): Promise<ReviewRow> {
  const parsed = reviewOrderSchema.safeParse(input);
  if (!parsed.success) {
    throw new DomainError("VALIDATION", "Invalid review request.");
  }
  return callRpc("review_order", {
    p_order_id: parsed.data.orderId,
    p_expected_version: parsed.data.expectedVersion,
    p_review_notes: parsed.data.reviewNotes ?? null,
  });
}

export async function closeOrder(input: unknown): Promise<ReviewRow> {
  const parsed = closeOrderSchema.safeParse(input);
  if (!parsed.success) {
    throw new DomainError("VALIDATION", "Invalid close request.");
  }
  return callRpc("close_order", {
    p_order_id: parsed.data.orderId,
    p_expected_version: parsed.data.expectedVersion,
  });
}

export async function rescheduleOrder(input: unknown): Promise<OrderRow> {
  const parsed = rescheduleSchema.safeParse(input);
  if (!parsed.success) {
    throw new DomainError("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid reschedule.");
  }
  return callRpc("reschedule_order", {
    p_order_id: parsed.data.orderId,
    p_expected_version: parsed.data.expectedVersion,
    p_scheduled_at: parsed.data.scheduledAt,
    p_reason: parsed.data.reason,
  });
}

export async function registerAttachment(input: unknown): Promise<AttachmentRow> {
  const parsed = registerAttachmentSchema.safeParse(input);
  if (!parsed.success) {
    throw new DomainError("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid attachment.");
  }
  return callRpc("register_attachment", {
    p_order_id: parsed.data.orderId,
    p_object_path: parsed.data.objectPath,
    p_file_name: parsed.data.fileName,
    p_mime_type: parsed.data.mimeType,
    p_size_bytes: parsed.data.sizeBytes,
    p_purpose: parsed.data.purpose,
  });
}

export async function removeAttachment(attachmentId: string): Promise<void> {
  const parsed = uuidSchema.safeParse(attachmentId);
  if (!parsed.success) throw new DomainError("VALIDATION", "Invalid attachment.");
  await callRpc("remove_attachment", { p_attachment_id: parsed.data });
}

export async function acknowledgeFlag(flagId: string): Promise<void> {
  const parsed = uuidSchema.safeParse(flagId);
  if (!parsed.success) throw new DomainError("VALIDATION", "Invalid flag.");
  await callRpc("acknowledge_flag", { p_flag_id: parsed.data });
}

/**
 * Full order detail. RLS restricts visibility; technician callers get the same
 * shape only for their assigned jobs. Events are filtered for technicians so
 * internal notes are not exposed.
 */
export async function getOrderDetail(orderId: string): Promise<OrderDetail> {
  const profile = await requireProfile();
  const id = uuidSchema.safeParse(orderId);
  if (!id.success) throw new DomainError("NOT_FOUND", "Order not found.");
  const supabase = await createSupabaseServerClient();

  const order = await queryRows<OrderRow>(
    supabase.from("orders").select("*").eq("id", id.data).maybeSingle()
  );
  if (profile.role === "technician" && order.assigned_technician_id !== profile.id) {
    throw new DomainError("NOT_FOUND", "Order not found.");
  }

  const [
    serviceType,
    branch,
    technician,
    creator,
    completion,
    payment,
    attachments,
    review,
    events,
    flags,
    notifications,
    whatsappDeliveries,
  ] = await Promise.all([
    queryRows<{ name: string }>(
      supabase.from("service_types").select("name").eq("id", order.service_type_id).single()
    ),
    queryRows<{ name: string }>(
      supabase.from("branches").select("name").eq("id", order.branch_id).single()
    ),
    order.assigned_technician_id
      ? queryRows<{ display_name: string }>(
          supabase
            .from("profiles")
            .select("display_name")
            .eq("id", order.assigned_technician_id)
            .maybeSingle()
        ).catch(() => null)
      : Promise.resolve(null),
    queryRows<{ display_name: string }>(
      supabase.from("profiles").select("display_name").eq("id", order.created_by).maybeSingle()
    ).catch(() => null),
    queryOptional<CompletionRow | null>(
      supabase.from("service_completions").select("*").eq("order_id", order.id).maybeSingle()
    ),
    queryOptional<PaymentRow | null>(
      supabase.from("payments").select("*").eq("order_id", order.id).maybeSingle()
    ),
    queryRows<AttachmentRow[]>(
      supabase
        .from("job_attachments")
        .select("*")
        .eq("order_id", order.id)
        .order("uploaded_at", { ascending: true })
    ),
    queryOptional<ReviewRow | null>(
      supabase.from("reviews").select("*").eq("order_id", order.id).maybeSingle()
    ),
    queryRows<Array<EventRow & { actor: { display_name: string } | null }>>(
      supabase
        .from("order_events")
        .select("*, actor:profiles!order_events_actor_id_fkey(display_name)")
        .eq("order_id", order.id)
        .order("created_at", { ascending: true })
        .order("event_seq", { ascending: true })
    ),
    queryRows<FlagRow[]>(
      supabase
        .from("review_flags")
        .select("*")
        .eq("order_id", order.id)
        .order("created_at", { ascending: true })
    ),
    profile.role === "technician"
      ? Promise.resolve([])
      : queryRows<NotificationRow[]>(
          supabase
            .from("notifications")
            .select("*")
            .eq("order_id", order.id)
            .order("created_at", { ascending: true })
        ),
    profile.role === "technician"
      ? Promise.resolve([])
      : callRpc("list_whatsapp_deliveries", { p_order_id: order.id }),
  ]);

  const visibleEvents =
    profile.role === "technician"
      ? events.filter((e) => e.event_type !== "rescheduled" || e.to_status !== null)
      : events;

  return {
    order,
    serviceType: serviceType.name,
    branchName: branch.name,
    technicianName: technician?.display_name ?? null,
    // A technician cannot read admin or manager profiles, so name the role instead of "Unknown".
    creatorName: creator?.display_name ?? "Admin",
    completion,
    payment,
    attachments,
    review,
    events: visibleEvents.map((e) => ({
      ...e,
      actorName: e.actor?.display_name ?? actorRoleFallback(e.event_type),
    })),
    flags,
    notifications,
    whatsappDeliveries,
  };
}

/** The role that performs each event, shown when the actor's profile is not visible to the viewer. */
function actorRoleFallback(eventType: string): string {
  switch (eventType) {
    case "order_created":
    case "assigned":
    case "reassigned":
    case "rescheduled":
      return "Admin";
    case "reviewed":
    case "closed":
    case "flag_acknowledged":
      return "Manager";
    case "started":
    case "job_done":
    case "attachment_added":
    case "attachment_removed":
    case "payment_recorded":
      return "Technician";
    default:
      return "System";
  }
}

export { latestDelivery };

/** How many completed jobs the technician's list shows; active jobs are never capped. */
export const TECHNICIAN_COMPLETED_JOBS_LIMIT = 50;

type TechnicianJobRow = OrderRow & { service_types: { name: string } };

/**
 * Technician's own jobs grouped for the mobile list. Active and completed jobs are separate queries so
 * a long history can never push an active job out of the response: active jobs are returned in full,
 * completed jobs are limited to the most recent ones and the true total is reported.
 */
export async function listTechnicianJobs(): Promise<{
  active: Array<OrderRow & { serviceTypeName: string }>;
  completed: Array<OrderRow & { serviceTypeName: string }>;
  completedTotal: number;
}> {
  const profile = await requireProfile("technician");
  const supabase = await createSupabaseServerClient();

  const [activeResult, completedResult] = await Promise.all([
    supabase
      .from("orders")
      .select("*, service_types!inner(name)")
      .eq("assigned_technician_id", profile.id)
      .in("status", ["assigned", "in_progress"])
      .order("updated_at", { ascending: false }),
    supabase
      .from("orders")
      .select("*, service_types!inner(name)", { count: "exact" })
      .eq("assigned_technician_id", profile.id)
      .in("status", ["job_done", "reviewed", "closed"])
      .order("updated_at", { ascending: false })
      .limit(TECHNICIAN_COMPLETED_JOBS_LIMIT),
  ]);
  if (activeResult.error || completedResult.error) {
    throw mapRpcError(activeResult.error ?? completedResult.error ?? {});
  }

  const withServiceName = (rows: unknown) =>
    ((rows ?? []) as TechnicianJobRow[]).map((row) => ({
      ...row,
      serviceTypeName: row.service_types.name,
    }));
  const completed = withServiceName(completedResult.data);

  // Work in progress first, then the next appointment, then jobs with no appointment yet.
  const active = withServiceName(activeResult.data).sort((a, b) => {
    if (a.status !== b.status) return a.status === "in_progress" ? -1 : 1;
    if (a.scheduled_at && b.scheduled_at) return a.scheduled_at.localeCompare(b.scheduled_at);
    if (a.scheduled_at || b.scheduled_at) return a.scheduled_at ? -1 : 1;
    return b.updated_at.localeCompare(a.updated_at);
  });

  return {
    active,
    completed,
    completedTotal: completedResult.count ?? completed.length,
  };
}

export interface ReviewQueueItem {
  order: OrderRow;
  serviceType: string;
  technicianName: string;
  finalAmountSen: number;
  completedAt: string;
  unread: boolean;
  flags: FlagRow[];
}

export interface ReviewQueueSummary {
  awaitingReview: number;
  awaitingClosure: number;
}

interface ReviewQueueParams {
  branchId?: string | null;
  startUtc?: string | null;
  endExclusiveUtc?: string | null;
  limit?: number;
  offset?: number;
}

/**
 * Directly testable manager queue. The caller supplies the signed-in user's
 * RLS-scoped client; the profile supplies the same scope defense-in-depth check
 * used by the server wrapper. Both completed states remain here until closure:
 * job_done needs review, reviewed needs the final close action.
 */
export async function queryReviewQueue(
  supabase: ScopedClient,
  profile: Pick<SessionProfile, "id" | "branchId" | "allBranches">,
  params: ReviewQueueParams = {}
): Promise<{ rows: ReviewQueueItem[]; total: number; summary: ReviewQueueSummary }> {
  const branchId = params.branchId ?? null;
  if (branchId && !(profile.allBranches || profile.branchId === branchId)) {
    throw new DomainError("FORBIDDEN", "That branch is outside your scope.");
  }
  const limit = Math.min(Math.max(params.limit ?? 25, 1), 100);
  const offset = Math.max(params.offset ?? 0, 0);

  let query = supabase
    .from("orders")
    .select(
      "*, service_types!inner(name), technician:profiles!orders_assigned_technician_id_fkey(display_name), service_completions!inner(*)"
    )
    .in("status", ["job_done", "reviewed"]);
  let countQuery = supabase
    .from("orders")
    .select("id, service_completions!inner(completed_at)", {
      count: "exact",
      head: true,
    })
    .in("status", ["job_done", "reviewed"]);
  const summaryQuery = (status: "job_done" | "reviewed") => {
    let summary = supabase
      .from("orders")
      .select("id, service_completions!inner(completed_at)", {
        count: "exact",
        head: true,
      })
      .eq("status", status);
    if (branchId) summary = summary.eq("branch_id", branchId);
    if (params.startUtc && params.endExclusiveUtc) {
      summary = summary
        .gte("service_completions.completed_at", params.startUtc)
        .lt("service_completions.completed_at", params.endExclusiveUtc);
    }
    return summary;
  };

  if (branchId) {
    query = query.eq("branch_id", branchId);
    countQuery = countQuery.eq("branch_id", branchId);
  }
  if (params.startUtc && params.endExclusiveUtc) {
    query = query
      .gte("service_completions.completed_at", params.startUtc)
      .lt("service_completions.completed_at", params.endExclusiveUtc);
    countQuery = countQuery
      .gte("service_completions.completed_at", params.startUtc)
      .lt("service_completions.completed_at", params.endExclusiveUtc);
  }

  const [
    { data, error },
    { count, error: countError },
    { count: awaitingReview, error: reviewError },
    { count: awaitingClosure, error: closureError },
  ] = await Promise.all([
    query
      // Parent ordering requires the embedded !inner relationship expression.
      // `referencedTable` only orders the embedded rows, not the queue pages.
      .order("service_completions(completed_at)", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + limit - 1),
    countQuery,
    summaryQuery("job_done"),
    summaryQuery("reviewed"),
  ]);
  if (error || countError || reviewError || closureError) {
    throw mapRpcError(error ?? countError ?? reviewError ?? closureError ?? {});
  }
  const summary: ReviewQueueSummary = {
    awaitingReview: awaitingReview ?? 0,
    awaitingClosure: awaitingClosure ?? 0,
  };

  const scoped = (
    (data ?? []) as unknown as Array<
      OrderRow & {
        service_types: { name: string };
        technician: { display_name: string } | null;
        // service_completions.order_id is unique, so PostgREST returns a
        // one-to-one object. Accept an array defensively for compatibility.
        service_completions: CompletionRow | CompletionRow[];
      }
    >
  ).filter((o) => profile.allBranches || o.branch_id === profile.branchId);

  const orderIds = scoped.map((o) => o.id);
  const [notifications, flags] = orderIds.length
    ? await Promise.all([
        queryRows<NotificationRow[]>(
          supabase
            .from("notifications")
            .select("*")
            .in("order_id", orderIds)
            .eq("type", "manager_job_done")
            .eq("recipient_user_id", profile.id)
        ),
        queryRows<FlagRow[]>(supabase.from("review_flags").select("*").in("order_id", orderIds)),
      ])
    : [[], []];

  const rows = scoped.map((o) => {
    const completion = Array.isArray(o.service_completions)
      ? o.service_completions[0]
      : o.service_completions;
    return {
      order: o,
      serviceType: o.service_types.name,
      technicianName: o.technician?.display_name ?? "Unassigned",
      finalAmountSen: completion?.final_amount_sen ?? 0,
      completedAt: completion?.completed_at ?? o.updated_at,
      unread: notifications.some((n) => n.order_id === o.id && n.status === "unread"),
      flags: flags.filter((f) => f.order_id === o.id),
    };
  });
  return { rows, total: count ?? 0, summary };
}

export async function listReviewQueue(
  params: ReviewQueueParams = {}
): Promise<{ rows: ReviewQueueItem[]; total: number; summary: ReviewQueueSummary }> {
  const profile = await requireProfile("manager");
  const supabase = await createSupabaseServerClient();
  return queryReviewQueue(supabase, profile, params);
}

export async function listManagerNotifications(limit = 20): Promise<NotificationRow[]> {
  const profile = await requireProfile("manager");
  const supabase = await createSupabaseServerClient();
  return queryRows<NotificationRow[]>(
    supabase
      .from("notifications")
      .select("*")
      .eq("recipient_user_id", profile.id)
      .eq("type", "manager_job_done")
      .order("created_at", { ascending: false })
      .limit(limit)
  );
}

/** The newest unread completion alerts plus the true unread total (not capped by the list size). */
export async function listUnreadManagerNotifications(
  limit = 10
): Promise<{ rows: NotificationRow[]; total: number }> {
  const profile = await requireProfile("manager");
  const supabase = await createSupabaseServerClient();
  const { data, error, count } = await supabase
    .from("notifications")
    .select("*", { count: "exact" })
    .eq("recipient_user_id", profile.id)
    .eq("type", "manager_job_done")
    .eq("status", "unread")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) {
    throw mapRpcError(error as { message?: string; details?: string; code?: string });
  }
  const rows = (data ?? []) as NotificationRow[];
  return { rows, total: count ?? rows.length };
}

export async function markNotificationRead(notificationId: string): Promise<void> {
  const parsed = uuidSchema.safeParse(notificationId);
  if (!parsed.success) throw new DomainError("VALIDATION", "Invalid notification.");
  await callRpc("mark_notification_read", { p_notification_id: parsed.data });
}
