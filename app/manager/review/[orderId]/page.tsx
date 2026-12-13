import { notFound } from "next/navigation";
import { requireRolePage } from "@/lib/auth/guard";
import { getOrderDetail } from "@/lib/data/orders";
import { DomainError } from "@/lib/domain/types";
import {
  CompletionCard,
  EvidenceCard,
  FlagsCard,
  OrderSummaryCard,
  TimelineCard,
} from "@/components/orders/order-detail-sections";
import { Card, PageHeader } from "@/components/ui/primitives";
import { ReviewActions } from "./review-actions";
import { allowExternalWhatsapp } from "@/lib/supabase/env";
import { renderCustomerJobDoneMessage } from "@/lib/notifications/whatsapp";
import { WhatsappDraftCard } from "@/app/technician/jobs/[orderId]/whatsapp-draft-card";
import { buildSupervisorEvidence, getLatestSupervisorAssessment } from "@/lib/ai/supervisor-data";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { SupervisorAssessmentCard } from "@/components/manager/supervisor-assessment-card";
import { latestDelivery } from "@/lib/data/orders";

export const dynamic = "force-dynamic";

export default async function ManagerReviewDetailPage({
  params,
}: {
  params: Promise<{ orderId: string }>;
}) {
  await requireRolePage("manager");
  const { orderId } = await params;

  let detail;
  try {
    detail = await getOrderDetail(orderId);
  } catch (error) {
    if (error instanceof DomainError && error.code === "NOT_FOUND") notFound();
    throw error;
  }

  const message = detail.completion
    ? renderCustomerJobDoneMessage({
        customerName: detail.order.customer_name,
        orderNo: detail.order.order_no,
        technicianName: detail.technicianName ?? "Technician",
        completedAtIso: detail.completion.completed_at,
      })
    : "";
  const supervisorEvidence =
    detail.completion && detail.flags.length > 0
      ? buildSupervisorEvidence({
          order: detail.order,
          completion: detail.completion,
          flags: detail.flags,
          attachments: detail.attachments,
        })
      : null;
  const supabase = await createSupabaseServerClient();
  const supervisorAssessment = supervisorEvidence
    ? await getLatestSupervisorAssessment(supabase, detail.order.id, supervisorEvidence)
    : null;
  const customerNotification = detail.notifications.find(
    (notification) => notification.type === "customer_job_done"
  );
  const customerDelivery = customerNotification
    ? latestDelivery(detail.whatsappDeliveries, customerNotification.id)
    : null;

  return (
    <div>
      <PageHeader
        eyebrow="Manager Portal"
        title={`Review ${detail.order.order_no}`}
        description="Inspect completion and evidence before approving."
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <OrderSummaryCard detail={detail} />
          <CompletionCard detail={detail} />
          <EvidenceCard detail={detail} />
          <FlagsCard detail={detail} canAcknowledge />
          {detail.completion ? (
            // Shown on every completed job, so the manager sees that the rules ran. The AI review
            // is offered only when there are alerts to explain.
            <SupervisorAssessmentCard
              orderId={detail.order.id}
              initial={supervisorAssessment}
              canGenerate={
                Boolean(supervisorEvidence) &&
                (detail.order.status === "job_done" || detail.order.status === "reviewed")
              }
              hasFlags={detail.flags.length > 0}
            />
          ) : null}
          {detail.completion ? (
            <WhatsappDraftCard
              message={message}
              phone={detail.order.customer_phone}
              allowExternal={allowExternalWhatsapp()}
              delivery={customerDelivery}
              liveSend={null}
            />
          ) : null}
          <TimelineCard detail={detail} />
        </div>
        <div className="space-y-4">
          <ReviewActions
            orderId={detail.order.id}
            version={detail.order.version}
            status={detail.order.status}
            existingReviewNotes={detail.review?.review_notes ?? null}
          />
          <Card>
            <h3 className="text-sm font-semibold text-slate-900">Review policy</h3>
            <p className="mt-1 text-sm text-slate-600">
              Review notes are optional. Review and close are separate audited actions; closing
              does not remove the completion from KPI totals.
            </p>
          </Card>
        </div>
      </div>
    </div>
  );
}