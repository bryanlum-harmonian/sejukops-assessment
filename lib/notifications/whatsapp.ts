import { formatMalaysiaDateTime } from "../domain/dates";
import { isSyntheticDemoPhone, normalizeWhatsappRecipient } from "./phone";

export const DEMO_EXTERNAL_WHATSAPP_DISABLED_REASON =
  "External WhatsApp is disabled for this synthetic demo. Preview and copy the message instead.";

export interface JobDoneMessageInput {
  customerName: string;
  orderNo: string;
  technicianName: string;
  completedAtIso: string;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * "11 Dec 2026, 11:32 AM" in Malaysia time (UTC+8, no daylight saving). This is the same text the
 * database writes into the stored draft (to_char 'DD Mon YYYY, HH12:MI AM'), so the message on
 * screen and the saved notification always match.
 */
export function formatJobDoneTimestamp(utcIso: string): string {
  const local = new Date(Date.parse(utcIso) + 8 * 60 * 60 * 1000);
  const hours = local.getUTCHours();
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(local.getUTCDate())} ${MONTHS[local.getUTCMonth()]} ${local.getUTCFullYear()}, ${pad(hour12)}:${pad(local.getUTCMinutes())} ${hours < 12 ? "AM" : "PM"}`;
}

/** Render the customer message from persisted values only. */
export function renderCustomerJobDoneMessage(input: JobDoneMessageInput): string {
  return [
    `Hi ${input.customerName},`,
    `Job ${input.orderNo} has been completed by Technician ${input.technicianName} at ${formatJobDoneTimestamp(
      input.completedAtIso
    )}.`,
    "Please check and leave feedback.",
    "Thank you!",
  ].join("\n");
}

export interface AssignmentMessageInput {
  technicianName: string;
  orderNo: string;
  customerName: string;
  serviceAddress: string;
  scheduledAtIso: string | null;
}

/** Technician assignment draft; opening is optional and never automatic. */
export function renderAssignmentMessage(input: AssignmentMessageInput): string {
  return [
    `Hi ${input.technicianName},`,
    `Job ${input.orderNo} is assigned to you for ${input.customerName}.`,
    `Address: ${input.serviceAddress}`,
    input.scheduledAtIso
      ? `Scheduled: ${formatMalaysiaDateTime(input.scheduledAtIso)}`
      : "Scheduled time is not set yet.",
    "Open SejukOps to review the job.",
  ].join("\n");
}

export interface WhatsappDraft {
  messageText: string;
  /** Link that may be opened. Null unless external opening is allowed for this recipient. */
  url: string | null;
  /**
   * A wa.me deep link with the message pre-filled, shown as text whenever the recipient number is
   * valid. It is addressed to the recipient only when opening it is allowed (then it equals `url`).
   * Otherwise it carries the message but no phone number, so copying or opening it can never
   * start a chat with a demo customer or with a number this environment has not approved.
   */
  previewUrl: string | null;
  recipientValid: boolean;
  externalAllowed: boolean;
  disabledReason: string | null;
}

export function buildWhatsappDraft(params: {
  messageText: string;
  recipientPhone: string | null;
  /** Config flag DEMO_ALLOW_EXTERNAL_WHATSAPP === "true". */
  allowExternal: boolean;
  /** Seed/demo numbers must never be dialed, even when the flag is on. */
  isSyntheticDemo: boolean;
}): WhatsappDraft {
  const normalized = params.recipientPhone
    ? normalizeWhatsappRecipient(params.recipientPhone)
    : { ok: false as const, reason: "No customer phone number on the order." };

  // The caller's flag and the number itself both count, so a demo number can never be unlocked by
  // writing it in a different format.
  const synthetic =
    params.isSyntheticDemo ||
    (params.recipientPhone ? isSyntheticDemoPhone(params.recipientPhone) : false);
  const externalAllowed = params.allowExternal && !synthetic && normalized.ok;
  const encodedMessage = encodeURIComponent(params.messageText);
  const recipientUrl = normalized.ok
    ? `https://wa.me/${normalized.e164Digits}?text=${encodedMessage}`
    : null;
  const previewUrl = normalized.ok
    ? externalAllowed
      ? recipientUrl
      : `https://wa.me/?text=${encodedMessage}`
    : null;

  return {
    messageText: params.messageText,
    url: externalAllowed ? recipientUrl : null,
    previewUrl,
    recipientValid: normalized.ok,
    externalAllowed,
    disabledReason: externalAllowed
      ? null
      : synthetic
        ? DEMO_EXTERNAL_WHATSAPP_DISABLED_REASON
        : !normalized.ok
          ? normalized.reason
          : "External WhatsApp is disabled in this environment.",
  };
}