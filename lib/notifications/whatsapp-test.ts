import { randomInt } from "node:crypto";
import { createSupabaseServiceClient } from "@/lib/supabase/service";
import {
  isWhatsappInboundForConfiguredNumber,
  isWhatsappServiceReplyConfigured,
  normalizeWhatsappInterviewerSender,
  parseWhatsappTestCode,
  sendWhatsappText,
  type WhatsappInboundMessage,
} from "./meta-whatsapp";
import type {
  WhatsappTestSessionRow,
  WhatsappTestSessionStatus,
} from "@/lib/supabase/database.types";

export type { WhatsappTestSessionRow, WhatsappTestSessionStatus };

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SERVICE_REPLY_TEXT =
  "SejukOps received your WhatsApp test message. This confirms the interviewer-initiated service reply path only; it is not a Job Done delivery receipt.";

export function generateWhatsappTestCode(): string {
  return Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
}

function serviceRpc(name: string, args: Record<string, unknown>) {
  return createSupabaseServiceClient().rpc(name as never, args as never);
}

function inboundSender(message: WhatsappInboundMessage): string | null {
  // Never infer a phone number from business metadata or an opaque BSUID.
  return (
    normalizeWhatsappInterviewerSender(message.fromWaId ?? "") ??
    normalizeWhatsappInterviewerSender(message.contactWaId ?? "")
  );
}

/**
 * Record the session and, when eligible, send exactly one service reply.
 * Returning the existing session for duplicate provider IDs makes Meta retries
 * idempotent. Any uncertain provider outcome is persisted and never retried.
 */
export async function processWhatsappInboundTest(
  message: WhatsappInboundMessage
): Promise<{
  matched: boolean;
  sessionId: string | null;
  status: WhatsappTestSessionStatus | null;
  duplicate: boolean;
}> {
  const code = parseWhatsappTestCode(message.text);
  if (!code || !isWhatsappInboundForConfiguredNumber(message)) {
    return { matched: false, sessionId: null, status: null, duplicate: false };
  }

  const sender = inboundSender(message);
  const serviceConfigured = isWhatsappServiceReplyConfigured();
  const replyAllowed = sender !== null && serviceConfigured;
  const replyBlockedReason = replyAllowed
    ? null
    : !serviceConfigured
      ? "WhatsApp service replies are disabled or not fully configured."
      : message.fromWaId || message.contactWaId
        ? "The sender is not on the approved interviewer-sender allowlist."
        : "Meta did not provide a phone-addressable sender identity.";

  const recorded = await serviceRpc("record_whatsapp_inbound_test", {
    p_provider_message_id: message.providerMessageId,
    p_code: code,
    p_sender_wa_id: sender?.slice(1) ?? null,
    p_sender_user_id: message.fromUserId ?? message.contactUserId,
    p_provider_timestamp: message.providerTimestamp,
    p_reply_allowed: replyAllowed,
    p_unsupported_reason: replyBlockedReason,
  });
  if (recorded.error) throw recorded.error;
  const session = recorded.data as WhatsappTestSessionRow | null;
  // PostgREST returns an all-null composite object (not JS null) when a
  // PL/pgSQL function returns no row.
  if (!session?.id) {
    return { matched: false, sessionId: null, status: null, duplicate: false };
  }
  if (session.inbound_message_id !== message.providerMessageId) {
    return { matched: true, sessionId: session.id, status: session.status, duplicate: true };
  }
  if (session.status !== "received") {
    return { matched: true, sessionId: session.id, status: session.status, duplicate: false };
  }

  const claimed = await serviceRpc("claim_whatsapp_test_reply", {
    p_session_id: session.id,
  });
  if (claimed.error) throw claimed.error;
  const claim = claimed.data as WhatsappTestSessionRow | null;
  if (!claim?.id || claim.status !== "sending") {
    return {
      matched: true,
      sessionId: session.id,
      status: claim?.id ? claim.status : session.status,
      duplicate: true,
    };
  }

  // Re-check the sender at send time; the RPC independently repeats its own
  // allowlist/synthetic checks against the persisted inbound timestamp.
  const recipient = normalizeWhatsappInterviewerSender(claim.sender_wa_id ?? "");
  const sent = recipient
    ? await sendWhatsappText({ recipientPhone: recipient, text: SERVICE_REPLY_TEXT })
    : {
        ok: false as const,
        outcome: "failed" as const,
        errorCode: "SENDER_NOT_ALLOWLISTED",
        errorTitle: "The verified sender is no longer eligible for a service reply.",
      };

  const saved = await serviceRpc("record_whatsapp_test_reply_result", {
    p_session_id: claim.id,
    p_status: sent.ok ? "accepted" : sent.outcome,
    p_provider_message_id: sent.ok ? sent.providerMessageId : null,
    p_error_code: sent.ok ? null : sent.errorCode,
    p_error_title: sent.ok ? null : sent.errorTitle,
  });
  if (saved.error) throw saved.error;
  const result = saved.data as WhatsappTestSessionRow | null;
  return {
    matched: true,
    sessionId: claim.id,
    status: result?.status ?? (sent.ok ? "accepted" : sent.outcome),
    duplicate: false,
  };
}