import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getCurrentProfile, mapRpcError } from "@/lib/auth/session";
import { DomainError } from "@/lib/domain/types";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { queryOptional, queryRows } from "@/lib/data/rpc";
import type {
  CompletionRow,
  EventRow,
  OrderRow,
  WhatsappDeliveryRow,
} from "@/lib/supabase/database.types";
import { formatMalaysiaDateTime } from "@/lib/domain/dates";
import {
  getCustomerJobDoneTemplate,
  getTechnicianAssignmentTemplate,
  getWhatsappProviderConfig,
  normalizeProviderRecipient,
  sendWhatsappTemplate,
} from "@/lib/notifications/meta-whatsapp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z
  .object({
    notificationId: z.string().uuid(),
    orderId: z.string().uuid(),
    confirmed: z.literal(true),
  })
  .strict();

const WINDOW_MS = 60_000;
const MAX_REQUESTS = 5;
const buckets = new Map<string, { count: number; resetAt: number }>();

function rateLimit(userId: string): boolean {
  const now = Date.now();
  const bucket = buckets.get(userId);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(userId, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  }
  if (bucket.count >= MAX_REQUESTS) return false;
  bucket.count += 1;
  return true;
}

function errorResponse(status: number, code: string, message: string) {
  return NextResponse.json(
    { error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

function deliveryView(row: WhatsappDeliveryRow) {
  return {
    id: row.id,
    status: row.status,
    providerMessageId: row.provider_message_id,
    providerError: row.provider_error_title,
    requestedAt: row.requested_at,
    updatedAt: row.updated_at,
    templateName: row.template_name,
  };
}

/**
 * Admin explicitly requests an approved template send to the configured test
 * recipient. Destination and text are resolved server-side from the persisted
 * order/notification; the browser cannot provide either.
 */
export async function POST(request: NextRequest) {
  const profile = await getCurrentProfile();
  if (!profile) return errorResponse(401, "UNAUTHENTICATED", "Sign in required.");
  if (profile.role !== "admin") {
    return errorResponse(403, "FORBIDDEN", "Only admins can send a WhatsApp test message.");
  }
  if (!rateLimit(profile.id)) {
    return errorResponse(429, "RATE_LIMITED", "Too many send attempts. Please wait a minute.");
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse(422, "VALIDATION", "Request body must be valid JSON.");
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return errorResponse(422, "VALIDATION", "Confirm the explicit test-message request.");
  }

  try {
    const supabase = await createSupabaseServerClient();
    const order = await queryRows<OrderRow>(
      supabase.from("orders").select("*").eq("id", parsed.data.orderId).maybeSingle()
    );
    const notification = await queryRows<{
      id: string;
      type: string;
      recipient_user_id: string | null;
      recipient_phone: string | null;
      message_text: string;
    }>(
      supabase
        .from("notifications")
        .select("id, type, recipient_user_id, recipient_phone, message_text")
        .eq("id", parsed.data.notificationId)
        .eq("order_id", order.id)
        .maybeSingle()
    );
    if (!["customer_job_done", "technician_assigned"].includes(notification.type)) {
      return errorResponse(422, "VALIDATION", "This notification cannot be sent externally.");
    }

    const recipient = await supabase.rpc(
      "resolve_whatsapp_recipient" as never,
      {
        p_notification_id: notification.id,
        p_order_id: order.id,
      } as never
    );
    if (recipient.error) throw recipient.error;
    const normalizedRecipient = normalizeProviderRecipient(String(recipient.data));
    if (!normalizedRecipient) {
      return errorResponse(
        422,
        "RECIPIENT_NOT_ALLOWLISTED",
        "Live test sends are restricted to the candidate's approved test recipient."
      );
    }

    const template =
      notification.type === "customer_job_done"
        ? getCustomerJobDoneTemplate()
        : getTechnicianAssignmentTemplate();
    if (
      !template ||
      !getWhatsappProviderConfig() ||
      process.env.WHATSAPP_LIVE_SEND_ENABLED?.trim() !== "true"
    ) {
      return errorResponse(
        503,
        "NOT_CONFIGURED",
        "WhatsApp live sending is disabled or its approved template is not configured."
      );
    }
    let assignmentEventId: string | null = null;
    if (notification.type === "technician_assigned") {
      const currentTechnicianId = order.assigned_technician_id;
      if (!currentTechnicianId || notification.recipient_user_id !== currentTechnicianId) {
        return errorResponse(409, "CONFLICT", "The assignment notification is stale.");
      }
      if (!["assigned", "in_progress"].includes(order.status)) {
        return errorResponse(
          409,
          "CONFLICT",
          "Assignment messages can only be sent while the job is active."
        );
      }

      // A→B→A reassignments create multiple notifications for the same
      // technician. Bind the send to the latest assignment event and its
      // latest matching notification, not merely any historical match.
      const latestEvent = await queryOptional<EventRow>(
        supabase
          .from("order_events")
          .select("*")
          .eq("order_id", order.id)
          .in("event_type", ["assigned", "reassigned"])
          .order("event_seq", { ascending: false })
          .limit(1)
          .maybeSingle()
      );
      const eventTechnicianId =
        latestEvent?.metadata &&
        typeof latestEvent.metadata === "object" &&
        !Array.isArray(latestEvent.metadata)
          ? latestEvent.metadata.technician_id
          : null;
      if (!latestEvent || eventTechnicianId !== currentTechnicianId) {
        return errorResponse(409, "CONFLICT", "The assignment notification is stale.");
      }
      const latestNotification = await queryOptional<{ id: string }>(
        supabase
          .from("notifications")
          .select("id")
          .eq("order_id", order.id)
          .eq("type", "technician_assigned")
          .eq("recipient_user_id", currentTechnicianId)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(1)
          .maybeSingle()
      );
      if (latestNotification?.id !== notification.id) {
        return errorResponse(409, "CONFLICT", "The assignment notification is stale.");
      }
      assignmentEventId = latestEvent.id;
    }
    if (notification.type === "customer_job_done" && !order.status.match(/job_done|reviewed|closed/)) {
      return errorResponse(
        409,
        "CONFLICT",
        "Customer completion messages require a completed job."
      );
    }

    const completion =
      notification.type === "customer_job_done"
        ? await queryRows<CompletionRow | null>(
            supabase
              .from("service_completions")
              .select("*")
              .eq("order_id", order.id)
              .maybeSingle()
          ).catch(() => null)
        : null;
    const parameters =
      notification.type === "customer_job_done"
        ? [
            order.customer_name,
            order.order_no,
            completion?.completed_at
              ? formatMalaysiaDateTime(completion.completed_at)
              : formatMalaysiaDateTime(order.updated_at),
          ]
        : [
            order.order_no,
            order.customer_name,
            order.service_address,
            order.scheduled_at ? formatMalaysiaDateTime(order.scheduled_at) : "Not scheduled",
          ];
    if (parameters.some((value) => value.length > 500)) {
      return errorResponse(422, "VALIDATION", "Template parameters are too long.");
    }

    const idempotencyKey =
      notification.type === "technician_assigned" && assignmentEventId
        ? `wa:assignment:${assignmentEventId}:${notification.id}:${template.name}`
        : `wa:notification:${notification.id}:${template.name}`;

    const { data: existingDelivery, error: existingDeliveryError } = await supabase
      .from("whatsapp_deliveries")
      .select("*")
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();
    if (existingDeliveryError) throw existingDeliveryError;
    const priorDelivery = existingDelivery as WhatsappDeliveryRow | null;
    if (
      priorDelivery &&
      ["sending", "accepted", "sent", "delivered", "read", "unknown"].includes(
        priorDelivery.status
      )
    ) {
      return NextResponse.json(
        { delivery: deliveryView(priorDelivery), duplicatePrevented: true },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    const attemptId = randomUUID();
    const claimed = await supabase.rpc(
      "claim_whatsapp_delivery" as never,
      {
        p_notification_id: notification.id,
        p_order_id: order.id,
        p_recipient_phone: normalizedRecipient,
        p_template_name: template.name,
        p_template_language: template.language,
        p_message_text: notification.message_text,
        p_idempotency_key: idempotencyKey,
        p_attempt_id: attemptId,
      } as never
    );
    if (claimed.error) throw claimed.error;
    const delivery = claimed.data as WhatsappDeliveryRow;
    if (delivery.send_token !== attemptId || delivery.status !== "sending") {
      return NextResponse.json(
        { delivery: deliveryView(delivery), duplicatePrevented: true },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    const sent = await sendWhatsappTemplate({
      recipientPhone: normalizedRecipient,
      template,
      parameters,
    });
    const outcome = sent.ok ? "accepted" : sent.outcome;
    const saved = await supabase.rpc(
      "record_whatsapp_delivery_result" as never,
      {
        p_delivery_id: delivery.id,
        p_attempt_id: attemptId,
        p_status: outcome,
        p_provider_message_id: sent.ok ? sent.providerMessageId : null,
        p_error_code: sent.ok ? null : sent.errorCode,
        p_error_title: sent.ok ? null : sent.errorTitle,
      } as never
    );
    if (saved.error) {
      return errorResponse(
        503,
        "DELIVERY_RECORD_UNAVAILABLE",
        sent.ok
          ? "Meta accepted the message, but its delivery record could not be saved."
          : "The provider outcome could not be saved. Check delivery status before retrying."
      );
    }

    const result = saved.data as WhatsappDeliveryRow;
    return NextResponse.json(
      {
        delivery: deliveryView(result),
        note: sent.ok
          ? "Accepted by WhatsApp. Awaiting delivery confirmation; this is not delivery proof."
          : result.status === "unknown"
            ? "The provider outcome is unknown. Do not retry blindly; check delivery status first."
            : "WhatsApp did not accept the message.",
      },
      {
        status: sent.ok ? 202 : 502,
        headers: { "Cache-Control": "no-store" },
      }
    );
  } catch (error) {
    if (error instanceof DomainError) {
      const status =
        error.code === "UNAUTHENTICATED"
          ? 401
          : error.code === "FORBIDDEN"
            ? 403
            : error.code === "NOT_FOUND"
              ? 404
              : error.code === "CONFLICT"
                ? 409
                : 422;
      return errorResponse(status, error.code, error.message);
    }
    const rpcError = error as { message?: string; details?: string; code?: string };
    if (rpcError?.message || rpcError?.details || rpcError?.code) {
      const mapped = mapRpcError(rpcError);
      const status =
        mapped.code === "UNAUTHENTICATED"
          ? 401
          : mapped.code === "FORBIDDEN" || mapped.code === "NOT_FOUND"
            ? 403
            : mapped.code === "CONFLICT"
              ? 409
              : mapped.code === "VALIDATION"
                ? 422
                : 503;
      return errorResponse(status, mapped.code, mapped.message);
    }
    return errorResponse(503, "UNAVAILABLE", "WhatsApp delivery is unavailable right now.");
  }
}
