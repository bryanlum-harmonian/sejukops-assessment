import { notFound } from "next/navigation";
import { requireRolePage } from "@/lib/auth/guard";
import { getOrderDetail, listTechnicians } from "@/lib/data/orders";
import { DomainError } from "@/lib/domain/types";
import { canAdminReassign } from "@/lib/domain/state-machine";
import {
  CompletionCard,
  EvidenceCard,
  FlagsCard,
  OrderSummaryCard,
  TimelineCard,
} from "@/components/orders/order-detail-sections";
import { Card, PageHeader } from "@/components/ui/primitives";
import { AssignPanel } from "./assign-panel";
import { ReschedulePanel } from "./reschedule-panel";
import { allowExternalWhatsapp } from "@/lib/supabase/env";
import { latestDelivery } from "@/lib/data/orders";
import { renderCustomerJobDoneMessage } from "@/lib/notifications/whatsapp";
import { WhatsappDraftCard } from "@/app/technician/jobs/[orderId]/whatsapp-draft-card";
import { isWhatsappLiveSendConfigured } from "@/lib/notifications/meta-whatsapp";

export const dynamic = "force-dynamic";

export default async function AdminOrderDetailPage({ params }: { params: Promise<{ orderId: string }> }) {
  await requireRolePage("admin");
  const { orderId } = await params;

  let detail;
  try {
    detail = await getOrderDetail(orderId);
  } catch (error) {
    if (error instanceof DomainError && error.code === "NOT_FOUND") notFound();
    throw error;
  }

  const technicians = canAdminReassign(detail.order.status)
    ? (await listTechnicians()).filter((t) => t.branch_id === detail.order.branch_id)
    : [];
  const assignmentNotification = detail.notifications
    .filter(
      (notification) =>
        notification.type === "technician_assigned" &&
        notification.recipient_user_id === detail.order.assigned_technician_id
    )
    .sort(
      (a, b) =>
        new Date(b.created_at).getTime() - new Date(a.created_at).getTime() ||
        b.id.localeCompare(a.id)
    )[0];
  const assignmentDelivery = assignmentNotification
    ? latestDelivery(detail.whatsappDeliveries, assignmentNotification.id)
    : null;
  const customerNotification = detail.notifications.find(
    (notification) => notification.type === "customer_job_done"
  );
  const customerDelivery = customerNotification
    ? latestDelivery(detail.whatsappDeliveries, customerNotification.id)
    : null;
  const customerMessage = detail.completion
    ? renderCustomerJobDoneMessage({
        customerName: detail.order.customer_name,
        orderNo: detail.order.order_no,
        technicianName: detail.technicianName ?? "Technician",
        completedAtIso: detail.completion.completed_at,
      })
    : "";

  return (
    <div>
      <PageHeader
        eyebrow="Admin Portal"
        title={`Order ${detail.order.order_no}`}
        description="Customer, assignment, completion and audit history."
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <OrderSummaryCard detail={detail} />
          <CompletionCard detail={detail} />
          <EvidenceCard detail={detail} />
          <FlagsCard detail={detail} />
          {detail.completion && customerNotification ? (
            <WhatsappDraftCard
              message={customerMessage}
              phone={detail.order.customer_phone}
              allowExternal={allowExternalWhatsapp()}
              delivery={customerDelivery}
              liveSend={
                isWhatsappLiveSendConfigured(
                    "customer_job_done",
                    detail.order.customer_phone
                  )
                  ? {
                      notificationId: customerNotification.id,
                      orderId: detail.order.id,
                    }
                  : null
              }
            />
          ) : null}
          <TimelineCard detail={detail} />
        </div>
        <div className="space-y-4">
          {canAdminReassign(detail.order.status) ? (
            <AssignPanel
              orderId={detail.order.id}
              version={detail.order.version}
              currentTechnicianId={detail.order.assigned_technician_id}
              technicians={technicians}
              order={{
                orderNo: detail.order.order_no,
                customerName: detail.order.customer_name,
                serviceAddress: detail.order.service_address,
                scheduledAt: detail.order.scheduled_at,
              }}
              allowExternalWhatsapp={allowExternalWhatsapp()}
              assignmentNotificationId={assignmentNotification?.id ?? null}
              assignmentDelivery={assignmentDelivery}
              liveSendAvailable={isWhatsappLiveSendConfigured(
                "technician_assigned",
                technicians.find((tech) => tech.id === detail.order.assigned_technician_id)
                  ?.contact_phone ?? null
              )}
            />
          ) : (
            <Card>
              <h3 className="text-sm font-semibold text-slate-900">Assignment locked</h3>
              <p className="mt-1 text-sm text-slate-600">
                The technician cannot be changed after work has started or completed.
              </p>
            </Card>
          )}
          {["new", "assigned", "in_progress"].includes(detail.order.status) ? (
            <ReschedulePanel
              orderId={detail.order.id}
              version={detail.order.version}
              currentScheduledAt={detail.order.scheduled_at}
            />
          ) : null}
          <Card>
            <h3 className="text-sm font-semibold text-slate-900">Next action</h3>
            <p className="mt-1 text-sm text-slate-600">
              {detail.order.status === "new"
                ? "Assign an active technician in this branch."
                : detail.order.status === "assigned"
                  ? "Waiting for the technician to start the job."
                  : detail.order.status === "in_progress"
                    ? "Technician is working on the job."
                    : detail.order.status === "job_done"
                      ? "Manager review is required."
                      : detail.order.status === "reviewed"
                        ? "Manager can close this order."
                        : "Order is closed and preserved for audit."}
            </p>
          </Card>
        </div>
      </div>
    </div>
  );
}