"use client";

import { useState } from "react";
import { Alert, Button } from "@/components/ui/primitives";

export type WhatsappDeliveryView = {
  status: string;
  providerError?: string | null;
  providerMessageId?: string | null;
  updatedAt?: string;
};

type SendState = WhatsappDeliveryView;

const STATUS_LABEL: Record<string, string> = {
  sending: "Sending…",
  accepted: "Accepted by WhatsApp — awaiting delivery confirmation",
  sent: "Sent by WhatsApp",
  delivered: "Delivered",
  read: "Read",
  failed: "Failed",
  unknown: "Unknown outcome — check before retrying",
};

export function WhatsappDeliveryStatus({
  delivery,
}: {
  delivery: WhatsappDeliveryView;
}) {
  return (
    <p className="text-sm font-medium text-slate-700">
      {STATUS_LABEL[delivery.status] ?? delivery.status}
    </p>
  );
}

/** Explicit, admin-confirmed Cloud API test send. Never rendered for technicians. */
export function WhatsappSendButton({
  notificationId,
  orderId,
  initialDelivery,
  recipientDescription = "the approved test recipient",
}: {
  notificationId: string;
  orderId: string;
  initialDelivery?: SendState | null;
  recipientDescription?: string;
}) {
  const [delivery, setDelivery] = useState<SendState | null>(initialDelivery ?? null);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const active = delivery
    ? ["sending", "accepted", "sent", "delivered", "read", "unknown"].includes(delivery.status)
    : false;

  async function send() {
    setPending(true);
    setError(null);
    setNote(null);
    try {
      const response = await fetch("/api/whatsapp/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notificationId, orderId, confirmed: true }),
      });
      const body = await response.json();
      if (body.delivery) setDelivery(body.delivery as SendState);
      if (!response.ok) {
        setError(body?.error?.message ?? "The test message could not be sent.");
      } else {
        setNote(body.note ?? null);
        setConfirming(false);
      }
    } catch {
      setError("The request failed. Check delivery status before trying again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mt-3 space-y-2 border-t border-slate-200 pt-3">
      <p className="text-xs text-slate-500">
        Live delivery is restricted to {recipientDescription}. API acceptance is not delivery
        proof; sent, delivered, read, failed, and unknown are tracked separately.
      </p>
      {delivery ? <WhatsappDeliveryStatus delivery={delivery} /> : null}
      {delivery?.providerError ? (
        <Alert tone="error">{delivery.providerError}</Alert>
      ) : null}
      {note ? <Alert tone="info">{note}</Alert> : null}
      {error ? <Alert tone="error">{error}</Alert> : null}

      {!active ? (
        confirming ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setConfirming(false)} disabled={pending}>
              Cancel
            </Button>
            <Button onClick={send} disabled={pending}>
              {pending ? "Sending…" : "Confirm live test send"}
            </Button>
          </div>
        ) : (
          <Button variant="secondary" onClick={() => setConfirming(true)}>
            Send live test message
          </Button>
        )
      ) : null}
    </div>
  );
}