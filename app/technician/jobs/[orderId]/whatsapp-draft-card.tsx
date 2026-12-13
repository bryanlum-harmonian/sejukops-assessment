"use client";

import { useState } from "react";
import { buildWhatsappDraft } from "@/lib/notifications/whatsapp";
import { isSyntheticDemoPhone } from "@/lib/notifications/phone";
import { Alert, Button, Card } from "@/components/ui/primitives";
import {
  WhatsappDeliveryStatus,
  WhatsappSendButton,
  type WhatsappDeliveryView,
} from "@/components/orders/whatsapp-send-button";

export function WhatsappDraftCard({
  message,
  phone,
  allowExternal,
  title = "Customer WhatsApp draft",
  recipientLabel = "customer",
  description = "The message to the customer is ready. Nothing is sent automatically: open it in WhatsApp, check it, then press Send.",
  delivery = null,
  liveSend = null,
}: {
  message: string;
  phone: string | null;
  allowExternal: boolean;
  title?: string;
  recipientLabel?: string;
  description?: string;
  delivery?: WhatsappDeliveryView | null;
  liveSend?: { notificationId: string; orderId: string } | null;
}) {
  const [copied, setCopied] = useState<"message" | "link" | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const synthetic = phone ? isSyntheticDemoPhone(phone) : true;
  const draft = buildWhatsappDraft({
    messageText: message,
    recipientPhone: phone,
    allowExternal,
    // Seeded data is synthetic: never open a real chat to demo numbers.
    isSyntheticDemo: synthetic,
  });

  async function copyText(text: string, kind: "message" | "link") {
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
    } catch {
      setCopied(null);
      setCopyError("Copy failed. Select the text above and copy it manually.");
    }
  }

  return (
    <Card>
      <h3 className="text-base font-semibold text-slate-900">{title}</h3>
      <p className="mt-1 text-sm text-slate-600">{description}</p>
      <pre className="mt-3 whitespace-pre-wrap rounded-md border border-slate-200 bg-slate-50 p-3 font-sans text-sm text-slate-800">
        {draft.messageText}
      </pre>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => void copyText(draft.messageText, "message")}>
          {copied === "message" ? "Copied" : "Copy message"}
        </Button>
        {draft.previewUrl ? (
          <Button variant="secondary" onClick={() => void copyText(draft.previewUrl ?? "", "link")}>
            {copied === "link" ? "Link copied" : "Copy link"}
          </Button>
        ) : null}
        {draft.url ? (
          <a href={draft.url} target="_blank" rel="noopener noreferrer">
            <Button>Open WhatsApp draft</Button>
          </a>
        ) : (
          <Button disabled>Open WhatsApp draft</Button>
        )}
      </div>
      {draft.previewUrl ? (
        <div className="mt-3">
          <p className="text-xs font-medium text-slate-600">WhatsApp deep link</p>
          <p
            className="mt-1 break-all rounded-md border border-slate-200 bg-white p-2 font-mono text-xs text-slate-700"
            data-testid="whatsapp-deep-link"
          >
            {draft.previewUrl}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {draft.url
              ? "Opens WhatsApp with this message ready to send. Nothing is sent until a person presses Send."
              : "Shown for reference only. It carries no phone number, so it cannot start a chat with a demo customer. For an approved real number the link is addressed to that number."}
          </p>
        </div>
      ) : null}
      {copyError ? (
        <div className="mt-3">
          <Alert tone="error">{copyError}</Alert>
        </div>
      ) : null}
      {!draft.externalAllowed ? (
        <div className="mt-3">
          <Alert tone="warning">
            {draft.disabledReason ??
              `External WhatsApp is disabled for this synthetic ${recipientLabel}. Preview and copy the message instead.`}
          </Alert>
        </div>
      ) : null}
      {liveSend ? (
        <WhatsappSendButton
          notificationId={liveSend.notificationId}
          orderId={liveSend.orderId}
          initialDelivery={delivery}
        />
      ) : delivery ? (
        <div className="mt-3 border-t border-slate-200 pt-3">
          <WhatsappDeliveryStatus delivery={delivery} />
        </div>
      ) : null}
    </Card>
  );
}