import { notFound } from "next/navigation";
import { requireRolePage } from "@/lib/auth/guard";
import { getOrderDetail } from "@/lib/data/orders";
import { DomainError } from "@/lib/domain/types";
import {
  CompletionCard,
  EvidenceCard,
  OrderSummaryCard,
  TimelineCard,
} from "@/components/orders/order-detail-sections";
import { Card, PageHeader } from "@/components/ui/primitives";
import { ORDER_STATUS_LABELS } from "@/lib/domain/state-machine";
import { StartJobButton } from "./start-job-button";
import { CompleteJobForm } from "./complete-job-form";
import { WhatsappDraftCard } from "./whatsapp-draft-card";
import { allowExternalWhatsapp } from "@/lib/supabase/env";
import { renderCustomerJobDoneMessage } from "@/lib/notifications/whatsapp";

export const dynamic = "force-dynamic";

export default async function TechnicianJobDetailPage({
  params,
}: {
  params: Promise<{ orderId: string }>;
}) {
  const profile = await requireRolePage("technician");
  const { orderId } = await params;

  let detail;
  try {
    detail = await getOrderDetail(orderId);
  } catch (error) {
    if (error instanceof DomainError && error.code === "NOT_FOUND") notFound();
    throw error;
  }

  const isAssigned = detail.order.assigned_technician_id === profile.id;
  const customerDraft = detail.notifications.find((n) => n.type === "customer_job_done");
  const message = detail.completion
    ? renderCustomerJobDoneMessage({
        customerName: detail.order.customer_name,
        orderNo: detail.order.order_no,
        technicianName: profile.displayName,
        completedAtIso: detail.completion.completed_at,
      })
    : customerDraft?.message_text ?? "";

  const status = detail.order.status;
  return (
    <div>
      <PageHeader
        eyebrow="Technician Portal · Service Job"
        title={detail.order.order_no}
        description={`${detail.order.customer_name} · ${ORDER_STATUS_LABELS[status]}`}
      />
      <div className="space-y-4">
        {/* The next step comes first, so a phone shows it without scrolling past the details. */}
        {isAssigned && status === "assigned" ? (
          <Card>
            <h3 className="text-base font-semibold text-slate-900">Ready to start?</h3>
            <p className="mt-1 text-sm text-slate-600">
              Press Start job when you begin. The status changes to In Progress and the completion
              form opens.
            </p>
            <div className="mt-4">
              <StartJobButton orderId={detail.order.id} version={detail.order.version} />
            </div>
          </Card>
        ) : null}

        {isAssigned && status === "in_progress" ? (
          <CompleteJobForm
            orderId={detail.order.id}
            version={detail.order.version}
            quotedPriceSen={detail.order.quoted_price_sen}
            orderNo={detail.order.order_no}
            technicianName={profile.displayName}
            existingAttachments={detail.attachments}
          />
        ) : null}

        {detail.completion ? (
          <>
            {/* Read from the database, so the confirmation is still here after a reload. */}
            <CompletionCard detail={detail} variant="job-done" />
            <WhatsappDraftCard
              message={message}
              phone={detail.order.customer_phone}
              allowExternal={allowExternalWhatsapp()}
            />
          </>
        ) : null}

        <OrderSummaryCard detail={detail} />
        <EvidenceCard detail={detail} canRemove={status === "in_progress" && isAssigned} />
        <TimelineCard detail={detail} />
      </div>
    </div>
  );
}

export const dynamicParams = true;