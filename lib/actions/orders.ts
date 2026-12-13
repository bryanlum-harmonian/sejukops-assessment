"use server";

import { revalidatePath } from "next/cache";
import {
  acknowledgeFlag as acknowledgeFlagData,
  assignOrder,
  closeOrder,
  completeOrder,
  createOrder,
  registerAttachment,
  removeAttachment,
  rescheduleOrder,
  reviewOrder,
  startOrder,
  updateTechnicianContact,
} from "../data/orders";
import { markNotificationRead } from "../data/orders";
import { DomainError, type DomainErrorCode } from "../domain/types";
import { completeOrderSchema } from "../validation/schemas";
import { createSupabaseServerClient } from "../supabase/server";
import { queryOptional } from "../data/rpc";
import type { OrderRow, PaymentRow } from "../supabase/database.types";

export interface ActionResult<T = void> {
  ok: boolean;
  data?: T;
  error?: { code: DomainErrorCode; message: string };
}

function toResult<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  return fn()
    .then((data) => ({ ok: true, data: data as T }))
    .catch((error: unknown) => {
      if (error instanceof DomainError) {
        return { ok: false, error: { code: error.code, message: error.message } };
      }
      return {
        ok: false,
        error: {
          code: "UNAVAILABLE",
          message: "The request could not be completed. Please try again.",
        },
      };
    });
}

function revalidateOrderPaths(orderId?: string) {
  revalidatePath("/admin/orders");
  revalidatePath("/technician/jobs");
  revalidatePath("/manager/review");
  revalidatePath("/manager/dashboard");
  if (orderId) {
    revalidatePath(`/admin/orders/${orderId}`);
    revalidatePath(`/technician/jobs/${orderId}`);
    revalidatePath(`/manager/review/${orderId}`);
  }
}

/** The saved order as the database stored it, so the summary never echoes the typed form. */
export interface CreatedOrderSummary {
  id: string;
  orderNo: string;
  customerName: string;
  customerPhone: string;
  serviceAddress: string;
  serviceTypeId: string;
  quotedPriceSen: number;
  assignedTechnicianId: string | null;
  branchId: string;
  status: OrderRow["status"];
  scheduledAt: string | null;
}

export async function createOrderAction(input: unknown): Promise<ActionResult<CreatedOrderSummary>> {
  return toResult(async () => {
    const order = await createOrder(input);
    revalidateOrderPaths(order.id);
    return {
      id: order.id,
      orderNo: order.order_no,
      customerName: order.customer_name,
      customerPhone: order.customer_phone,
      serviceAddress: order.service_address,
      serviceTypeId: order.service_type_id,
      quotedPriceSen: Number(order.quoted_price_sen),
      assignedTechnicianId: order.assigned_technician_id,
      branchId: order.branch_id,
      status: order.status,
      scheduledAt: order.scheduled_at,
    };
  });
}

export async function assignOrderAction(input: unknown): Promise<ActionResult<{ version: number }>> {
  return toResult(async () => {
    const order = await assignOrder(input);
    revalidateOrderPaths(order.id);
    return { version: order.version };
  });
}

export async function startOrderAction(input: unknown): Promise<ActionResult<{ version: number }>> {
  return toResult(async () => {
    const order = await startOrder(input);
    revalidateOrderPaths(order.id);
    return { version: order.version };
  });
}

export async function completeOrderAction(input: unknown): Promise<
  ActionResult<{
    finalAmountSen: number;
    completedAt: string;
    paymentAmountSen: number | null;
    paymentMethod: string | null;
    paymentStatus: "none" | "recorded" | "unavailable";
  }>
> {
  return toResult(async () => {
    const parsed = completeOrderSchema.safeParse(input);
    if (!parsed.success) {
      throw new DomainError("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid completion.");
    }
    const paymentRequested = Boolean(
      parsed.data.paymentAmount && Number(parsed.data.paymentAmount) > 0
    );
    const completion = await completeOrder(input);
    // Read the persisted payment rather than echoing client input into the
    // success state. RLS allows the assigned technician to see this row. A
    // failed post-commit read must not silently claim that no payment exists.
    const supabase = await createSupabaseServerClient();
    const payment = await queryOptional<PaymentRow | null>(
      supabase.from("payments").select("*").eq("order_id", completion.order_id).maybeSingle()
    ).catch(() => undefined);
    revalidateOrderPaths(completion.order_id);
    return {
      finalAmountSen: completion.final_amount_sen,
      completedAt: completion.completed_at,
      paymentAmountSen: payment?.amount_sen ?? null,
      paymentMethod: payment?.method ?? null,
      paymentStatus: payment
        ? "recorded"
        : paymentRequested
          ? "unavailable"
          : "none",
    };
  });
}

export async function reviewOrderAction(input: unknown): Promise<ActionResult> {
  return toResult(async () => {
    const review = await reviewOrder(input);
    revalidateOrderPaths(review.order_id);
  });
}

export async function closeOrderAction(input: unknown): Promise<ActionResult> {
  return toResult(async () => {
    const review = await closeOrder(input);
    revalidateOrderPaths(review.order_id);
  });
}

export async function rescheduleOrderAction(input: unknown): Promise<ActionResult> {
  return toResult(async () => {
    const order = await rescheduleOrder(input);
    revalidateOrderPaths(order.id);
  });
}

export async function registerAttachmentAction(
  input: unknown
): Promise<ActionResult<{ id: string; objectPath: string }>> {
  return toResult(async () => {
    const attachment = await registerAttachment(input);
    revalidateOrderPaths(attachment.order_id);
    return { id: attachment.id, objectPath: attachment.object_path };
  });
}

export async function removeAttachmentAction(input: {
  attachmentId: string;
  orderId: string;
}): Promise<ActionResult> {
  return toResult(async () => {
    await removeAttachment(input.attachmentId);
    revalidateOrderPaths(input.orderId);
  });
}

export async function acknowledgeFlagAction(input: {
  flagId: string;
  orderId: string;
}): Promise<ActionResult> {
  return toResult(async () => {
    await acknowledgeFlagData(input.flagId);
    revalidateOrderPaths(input.orderId);
  });
}

export async function markNotificationReadAction(input: {
  notificationId: string;
}): Promise<ActionResult> {
  return toResult(async () => {
    await markNotificationRead(input.notificationId);
    revalidatePath("/manager/review");
  });
}

export async function updateTechnicianContactAction(input: unknown): Promise<ActionResult> {
  return toResult(async () => {
    await updateTechnicianContact(input);
    revalidatePath("/admin/orders");
  });
}
