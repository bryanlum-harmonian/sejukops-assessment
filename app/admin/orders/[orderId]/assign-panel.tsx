"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { assignOrderAction, updateTechnicianContactAction } from "@/lib/actions/orders";
import type { TechnicianDirectoryRow } from "@/lib/supabase/database.types";
import { Alert, Button, Card, Label, Select } from "@/components/ui/primitives";
import { renderAssignmentMessage } from "@/lib/notifications/whatsapp";
import { WhatsappDraftCard } from "@/app/technician/jobs/[orderId]/whatsapp-draft-card";
import type { WhatsappDeliveryView } from "@/components/orders/whatsapp-send-button";

export function AssignPanel({
  orderId,
  version,
  currentTechnicianId,
  technicians,
  order,
  allowExternalWhatsapp,
  assignmentNotificationId = null,
  assignmentDelivery = null,
  liveSendAvailable = false,
}: {
  orderId: string;
  version: number;
  currentTechnicianId: string | null;
  technicians: TechnicianDirectoryRow[];
  order: {
    orderNo: string;
    customerName: string;
    serviceAddress: string;
    scheduledAt: string | null;
  };
  allowExternalWhatsapp: boolean;
  assignmentNotificationId?: string | null;
  assignmentDelivery?: WhatsappDeliveryView | null;
  liveSendAvailable?: boolean;
}) {
  const router = useRouter();
  const [technicianId, setTechnicianId] = useState(currentTechnicianId ?? "");
  const [contactPhone, setContactPhone] = useState(
    technicians.find((tech) => tech.id === currentTechnicianId)?.contact_phone ?? ""
  );
  const [error, setError] = useState<string | null>(null);
  const [contactMessage, setContactMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const selected = technicians.find((tech) => tech.id === technicianId);

  function selectTechnician(id: string) {
    setTechnicianId(id);
    setContactPhone(technicians.find((tech) => tech.id === id)?.contact_phone ?? "");
    setContactMessage(null);
  }

  return (
    <div className="space-y-4">
      <Card>
        <h3 className="text-sm font-semibold text-slate-900">
          {currentTechnicianId ? "Reassign technician" : "Assign technician"}
        </h3>
        <div className="mt-3 space-y-3">
          <div>
            <Label htmlFor="assign-tech">Active technician (same branch)</Label>
            <Select
              id="assign-tech"
              value={technicianId}
              onChange={(e) => selectTechnician(e.target.value)}
            >
              <option value="">Select technician</option>
              {technicians.map((tech) => (
                <option key={tech.id} value={tech.id}>
                  {tech.display_name}
                </option>
              ))}
            </Select>
          </div>
          {error ? <Alert tone="error">{error}</Alert> : null}
          {technicians.length === 0 ? (
            <p className="text-xs text-amber-800">
              No active technicians in this branch yet. The order stays New until one is added.
            </p>
          ) : null}
          {currentTechnicianId && technicianId === currentTechnicianId ? (
            <p className="text-xs text-slate-500">
              {selected?.display_name ?? "This technician"} is already assigned. Choose another
              technician to reassign.
            </p>
          ) : null}
          <Button
            className="w-full"
            // Reassigning the same technician would only add a duplicate event and notification.
            disabled={pending || !technicianId || technicianId === currentTechnicianId}
            onClick={() => {
              setError(null);
              startTransition(async () => {
                let result: Awaited<ReturnType<typeof assignOrderAction>>;
                try {
                  result = await assignOrderAction({
                    orderId,
                    technicianId,
                    expectedVersion: version,
                  });
                } catch {
                  setError("Connection problem. Check your connection and try again.");
                  return;
                }
                if (result.ok) {
                  router.refresh();
                } else {
                  setError(result.error?.message ?? "Assignment failed.");
                }
              });
            }}
          >
            {pending ? "Saving…" : currentTechnicianId ? "Reassign" : "Assign"}
          </Button>
        </div>
      </Card>

      {selected ? (
        <Card>
          <h3 className="text-sm font-semibold text-slate-900">Technician WhatsApp contact</h3>
          <p className="mt-1 text-xs text-slate-500">
            Optional. This is used only to prepare an assignment draft; no message is sent
            automatically. Demo numbers are synthetic.
          </p>
          <div className="mt-3 space-y-3">
            <div>
              <Label htmlFor="tech-contact">Contact phone</Label>
              <input
                id="tech-contact"
                type="tel"
                inputMode="tel"
                maxLength={20}
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
                placeholder="+60123456789"
                className="min-h-11 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-base sm:text-sm"
              />
            </div>
            {contactMessage ? <Alert tone="success">{contactMessage}</Alert> : null}
            <Button
              variant="secondary"
              className="w-full"
              disabled={pending}
              onClick={() => {
                setError(null);
                setContactMessage(null);
                startTransition(async () => {
                  let result: Awaited<ReturnType<typeof updateTechnicianContactAction>>;
                  try {
                    result = await updateTechnicianContactAction({
                      technicianId: selected.id,
                      contactPhone,
                    });
                  } catch {
                    setError("Connection problem. Check your connection and try again.");
                    return;
                  }
                  if (result.ok) {
                    setContactMessage("Contact saved.");
                    router.refresh();
                  } else {
                    setError(result.error?.message ?? "Could not save contact.");
                  }
                });
              }}
            >
              Save contact
            </Button>
          </div>
        </Card>
      ) : null}

      {selected?.contact_phone && selected.id === currentTechnicianId ? (
        <WhatsappDraftCard
          title="Technician assignment draft"
          recipientLabel="technician contact"
          description="Prepare a message to the assigned technician. It is not sent automatically; the user must explicitly open WhatsApp."
          message={renderAssignmentMessage({
            technicianName: selected.display_name,
            orderNo: order.orderNo,
            customerName: order.customerName,
            serviceAddress: order.serviceAddress,
            scheduledAtIso: order.scheduledAt,
          })}
          phone={selected.contact_phone}
          allowExternal={allowExternalWhatsapp}
          delivery={assignmentDelivery}
          liveSend={
            liveSendAvailable && assignmentNotificationId
              ? { notificationId: assignmentNotificationId, orderId }
              : null
          }
        />
      ) : null}
    </div>
  );
}
