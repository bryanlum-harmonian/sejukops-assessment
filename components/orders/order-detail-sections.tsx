import type { OrderDetail } from "@/lib/data/orders";
import { ORDER_STATUS_LABELS } from "@/lib/domain/state-machine";
import { formatMalaysiaDateTime } from "@/lib/domain/dates";
import { formatMyr } from "@/lib/domain/money";
import { flagTitle } from "@/lib/domain/flags";
import { paymentMethodLabel } from "@/lib/domain/payment-methods";
import { AcknowledgeFlagButton } from "@/components/manager/acknowledge-flag-button";
import { Card, StatusBadge } from "@/components/ui/primitives";
import { AttachmentList } from "./attachment-list";

export function OrderSummaryCard({
  detail,
  showCustomerContact = true,
}: {
  detail: OrderDetail;
  showCustomerContact?: boolean;
}) {
  const { order } = detail;
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm text-slate-500">Order</p>
          <h2 className="text-xl font-semibold text-slate-900">{order.order_no}</h2>
          <p className="mt-1 text-sm text-slate-600">
            {detail.serviceType} · {detail.branchName}
          </p>
        </div>
        <StatusBadge status={order.status} label={ORDER_STATUS_LABELS[order.status]} />
      </div>

      <dl className="mt-5 grid gap-4 text-sm sm:grid-cols-2">
        <Item label="Customer Name" value={order.customer_name} />
        {showCustomerContact ? <Item label="Phone" value={order.customer_phone} /> : null}
        {showCustomerContact ? (
          <div className="sm:col-span-2">
            <Item label="Address" value={order.service_address} />
            <a
              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(order.service_address)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-1 inline-block text-sm font-medium text-blue-700 underline-offset-2 hover:underline"
            >
              Open in Maps
            </a>
          </div>
        ) : null}
        <div className="sm:col-span-2">
          <Item label="Problem Description" value={order.problem_description} />
        </div>
        <Item label="Quoted Price" value={formatMyr(order.quoted_price_sen)} />
        <Item label="Assigned Technician" value={detail.technicianName ?? "Not assigned yet"} />
        <Item
          label="Appointment"
          value={order.scheduled_at ? formatMalaysiaDateTime(order.scheduled_at) : "Not scheduled"}
        />
        <Item label="Created" value={`${detail.creatorName} · ${formatMalaysiaDateTime(order.created_at)}`} />
        {order.admin_notes ? (
          <div className="sm:col-span-2">
            <Item label="Admin Notes" value={order.admin_notes} />
          </div>
        ) : null}
      </dl>
    </Card>
  );
}

export function CompletionCard({
  detail,
  variant = "summary",
}: {
  detail: OrderDetail;
  /** "job-done" is the technician's confirmation at the top of the job page. */
  variant?: "summary" | "job-done";
}) {
  if (!detail.completion) return null;
  const { completion, order, payment } = detail;
  const receipt = payment?.receipt_attachment_id
    ? detail.attachments.find((a) => a.id === payment.receipt_attachment_id)
    : null;
  const jobDone = variant === "job-done";
  return (
    <Card className={jobDone ? "border-teal-300" : undefined}>
      <h3 className="text-base font-semibold text-slate-900">{jobDone ? "Job Done" : "Service completion"}</h3>
      {jobDone ? (
        <p className="mt-1 rounded-md bg-teal-50 px-3 py-2 text-sm text-teal-900">
          {order.status === "closed"
            ? "Saved and read-only. Reviewed and closed by the manager."
            : order.status === "reviewed"
              ? "Saved and read-only. Reviewed by the manager."
              : "Saved and read-only. The manager has been notified."}
        </p>
      ) : null}
      <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
        {jobDone ? <Item label="Order ID" value={order.order_no} /> : null}
        <Item label="Final Amount" value={formatMyr(completion.final_amount_sen)} />
        <Item label="Timestamp" value={formatMalaysiaDateTime(completion.completed_at)} />
        <Item label="Technician Name" value={detail.technicianName ?? "—"} />
        <div className="sm:col-span-2">
          <Item label="Work Done" value={completion.work_done} />
        </div>
        <Item label="Quoted Price" value={formatMyr(order.quoted_price_sen)} />
        <Item label="Extra Charges" value={formatMyr(completion.extra_charges_sen)} />
        <Item
          label="Photos / files"
          value={String(detail.attachments.filter((a) => a.purpose === "evidence").length)}
        />
        <Item
          label="Payment"
          value={
            payment
              ? `${formatMyr(payment.amount_sen)} · ${paymentMethodLabel(payment.method)}`
              : "No payment recorded"
          }
        />
        {payment ? <Item label="Receipt" value={receipt?.file_name ?? "No receipt attached"} /> : null}
        {completion.remarks ? (
          <div className="sm:col-span-2">
            <Item label="Remarks" value={completion.remarks} />
          </div>
        ) : null}
      </dl>
    </Card>
  );
}

export function EvidenceCard({
  detail,
  canRemove = false,
}: {
  detail: OrderDetail;
  canRemove?: boolean;
}) {
  const evidence = detail.attachments.filter((a) => a.purpose === "evidence");
  const receipts = detail.attachments.filter((a) => a.purpose === "receipt");
  return (
    <Card>
      <h3 className="text-base font-semibold text-slate-900">
        Evidence <span className="font-normal text-slate-500">({evidence.length}/6)</span>
      </h3>
      {evidence.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500">
          {detail.completion
            ? "No photos or other evidence of the work were attached."
            : canRemove
              ? "No photos or files yet. You can still mark the job done, but the manager will see an alert."
              : "No photos or files yet."}
        </p>
      ) : (
        <AttachmentList attachments={evidence} canRemove={canRemove} orderId={detail.order.id} />
      )}
      {receipts.length > 0 ? (
        <div className="mt-5 border-t border-slate-200 pt-4">
          <h4 className="text-sm font-semibold text-slate-900">Private payment receipt</h4>
          <p className="mt-1 text-xs text-slate-500">
            Separate from job evidence. Preview uses the same authorized signed-link access.
          </p>
          <AttachmentList
            attachments={receipts}
            canRemove={false}
            orderId={detail.order.id}
          />
        </div>
      ) : null}
    </Card>
  );
}

export function FlagsCard({
  detail,
  canAcknowledge = false,
  aiExplanation,
}: {
  detail: OrderDetail;
  canAcknowledge?: boolean;
  aiExplanation?: {
    mode: "ai" | "system_fallback";
    source: "Amazon Bedrock" | "Deterministic rules";
    explanations: Array<{ code: string; text: string }>;
  } | null;
}) {
  if (detail.flags.length === 0) return null;
  return (
    <Card>
      <h3 className="text-base font-semibold text-slate-900">Alerts for review</h3>
      <p className="mt-1 text-xs text-slate-500">
        These alerts come from fixed rules. An alert is a prompt to check, not proof of a problem.
        {aiExplanation?.mode === "ai"
          ? " The AI explanations are written from the same evidence."
          : ""
        }
      </p>
      <ul className="mt-3 space-y-2">
        {detail.flags.map((flag) => (
          <li
            key={flag.id}
            className="flex flex-wrap items-start justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm"
          >
            {/* The text takes the free width, so the button stays beside it unless the screen is narrow. */}
            <div className="min-w-0 flex-1 basis-60">
              <p className="font-medium text-amber-900">
                {flagTitle(flag.rule_code)}
              </p>
              <p className="text-amber-800">{flag.explanation}</p>
              {aiExplanation?.mode === "ai" ? (
                <p className="mt-1 text-amber-800">
                  <span className="font-medium">AI explanation: </span>
                  {aiExplanation.explanations.find((item) => item.code === flag.rule_code)
                    ?.text}
                </p>
              ) : null}
              <p className="mt-1 text-xs text-amber-700">
                {flag.state === "acknowledged" ? "Acknowledged" : "Open"}
                {aiExplanation?.mode === "ai" ? ` · ${aiExplanation.source}` : ""}
              </p>
            </div>
            {canAcknowledge && flag.state === "open" ? (
              <AcknowledgeFlagButton flagId={flag.id} orderId={detail.order.id} />
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function TimelineCard({ detail }: { detail: OrderDetail }) {
  return (
    <Card>
      <h3 className="text-base font-semibold text-slate-900">Workflow timeline</h3>
      <ol className="mt-4 space-y-3">
        {detail.events.map((event) => (
          <li key={event.id} className="flex gap-3 text-sm">
            <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-blue-600" aria-hidden />
            <div>
              <p className="font-medium text-slate-800">
                {eventLabel(event.event_type)}
                {event.from_status && event.to_status
                  ? ` · ${ORDER_STATUS_LABELS[event.from_status]} → ${ORDER_STATUS_LABELS[event.to_status]}`
                  : ""}
              </p>
              <p className="text-xs text-slate-500">
                {event.actorName} · {formatMalaysiaDateTime(event.created_at)}
              </p>
              {typeof event.metadata === "object" && event.metadata && "reason" in event.metadata ? (
                <p className="text-xs text-slate-600">Reason: {String(event.metadata.reason)}</p>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function eventLabel(type: string): string {
  switch (type) {
    case "order_created":
      return "Order created";
    case "assigned":
      return "Technician assigned";
    case "reassigned":
      return "Technician reassigned";
    case "started":
      return "Job started";
    case "job_done":
      return "Job marked done";
    case "reviewed":
      return "Manager reviewed";
    case "closed":
      return "Order closed";
    case "rescheduled":
      return "Rescheduled";
    case "attachment_added":
      return "Attachment added";
    case "attachment_removed":
      return "Attachment removed";
    case "payment_recorded":
      return "Payment recorded";
    case "flag_acknowledged":
      return "Alert acknowledged";
    default:
      return type.replaceAll("_", " ");
  }
}

function Item({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-0.5 whitespace-pre-wrap break-words text-slate-900">{value}</dd>
    </div>
  );
}