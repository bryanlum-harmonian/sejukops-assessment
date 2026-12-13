import { createHmac, timingSafeEqual } from "node:crypto";
import { normalizeWhatsappRecipient } from "./phone";

export const WHATSAPP_GRAPH_VERSION = process.env.WHATSAPP_GRAPH_API_VERSION?.trim() || "v21.0";

export interface WhatsappTemplateConfig {
  name: string;
  language: string;
}

export interface WhatsappProviderConfig {
  accessToken: string;
  phoneNumberId: string;
  messagingAccountId?: string;
  appSecret: string;
  verifyToken: string;
  graphVersion: string;
}

/**
 * Webhook authentication is intentionally independent from outbound provider
 * credentials: a receive-only deployment may verify direct Meta signatures or
 * the AWS relay before an access token is configured.
 */
export interface WhatsappWebhookConfig {
  appSecret: string;
  verifyToken: string;
}

export interface WhatsappDeliveryLike {
  id: string;
  status: string;
  provider_message_id: string | null;
}

export type WhatsappSendResult =
  | { ok: true; providerMessageId: string; accepted: true }
  | { ok: false; outcome: "failed" | "unknown"; errorCode: string; errorTitle: string };

/** Read only server env. Missing config returns null rather than fake success. */
export function getWhatsappProviderConfig(): WhatsappProviderConfig | null {
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const appSecret = process.env.WHATSAPP_APP_SECRET?.trim();
  const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN?.trim();
  if (!accessToken || !phoneNumberId || !appSecret || !verifyToken) return null;
  return {
    accessToken,
    phoneNumberId,
    messagingAccountId: process.env.WHATSAPP_MESSAGING_ACCOUNT_ID?.trim() || undefined,
    appSecret,
    verifyToken,
    graphVersion: WHATSAPP_GRAPH_VERSION,
  };
}

export function getWhatsappWebhookConfig(): WhatsappWebhookConfig | null {
  const appSecret = process.env.WHATSAPP_APP_SECRET?.trim() ?? "";
  const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN?.trim() ?? "";
  if (!appSecret && !verifyToken) return null;
  return { appSecret, verifyToken };
}

export function getCustomerJobDoneTemplate(): WhatsappTemplateConfig | null {
  const name = process.env.WHATSAPP_CUSTOMER_JOB_DONE_TEMPLATE?.trim();
  if (!name) return null;
  return {
    name,
    language: process.env.WHATSAPP_TEMPLATE_LANGUAGE?.trim() || "en",
  };
}

export function getTechnicianAssignmentTemplate(): WhatsappTemplateConfig | null {
  const name = process.env.WHATSAPP_TECHNICIAN_ASSIGNMENT_TEMPLATE?.trim();
  if (!name) return null;
  return {
    name,
    language: process.env.WHATSAPP_TEMPLATE_LANGUAGE?.trim() || "en",
  };
}

/**
 * Explicit test-recipient allowlist. Values are server-only E.164 numbers.
 * Seeded demo numbers are always denied, even if an operator adds one by
 * mistake. This is the only live destination enabled by this release.
 */
export function getWhatsappTestAllowlist(): Set<string> {
  const raw = process.env.WHATSAPP_TEST_RECIPIENT_ALLOWLIST ?? "";
  const allowed = new Set<string>();
  for (const entry of raw.split(/[\s,]+/)) {
    if (!entry.trim()) continue;
    const normalized = normalizeWhatsappRecipient(entry.trim());
    if (!normalized.ok) continue;
    if (normalized.e164Digits.startsWith("601200000")) continue;
    allowed.add(`+${normalized.e164Digits}`);
  }
  return allowed;
}

export function isWhatsappTestRecipient(rawPhone: string): boolean {
  const normalized = normalizeWhatsappRecipient(rawPhone);
  if (!normalized.ok) return false;
  if (normalized.e164Digits.startsWith("601200000")) return false;
  return getWhatsappTestAllowlist().has(`+${normalized.e164Digits}`);
}

/**
 * Normalize an inbound Meta identity. Meta commonly supplies `from`/`wa_id` as
 * international digits without a leading `+` (for example `6012...`). Treat a
 * non-zero-prefixed 8–15 digit identifier as international, while still
 * supporting the app's explicit `+` and Malaysian local input forms.
 */
function normalizeWhatsappIdentity(rawPhone: string): PhoneNormalizationLike {
  const trimmed = rawPhone.trim();
  if (/^[1-9]\d{7,14}$/.test(trimmed)) {
    return normalizeWhatsappRecipient(`+${trimmed}`);
  }
  return normalizeWhatsappRecipient(trimmed);
}

type PhoneNormalizationLike =
  | { ok: true; e164Digits: string }
  | { ok: false; reason: string };

/**
 * Inbound allowlist for the interviewer service-reply demo. This is separate
 * from the outbound Job Done destination allowlist: knowing a short-lived test
 * code alone must not authorize a reply to an arbitrary sender.
 */
export function getWhatsappInterviewerSenderAllowlist(): Set<string> {
  const raw = process.env.WHATSAPP_INTERVIEWER_SENDER_ALLOWLIST ?? "";
  const allowed = new Set<string>();
  for (const entry of raw.split(/[\s,]+/)) {
    if (!entry.trim()) continue;
    const normalized = normalizeWhatsappIdentity(entry.trim());
    if (!normalized.ok) continue;
    if (normalized.e164Digits.startsWith("601200000")) continue;
    allowed.add(`+${normalized.e164Digits}`);
  }
  return allowed;
}

export function normalizeWhatsappInterviewerSender(rawPhone: string): string | null {
  const normalized = normalizeWhatsappIdentity(rawPhone);
  if (!normalized.ok) return null;
  const e164 = `+${normalized.e164Digits}`;
  if (normalized.e164Digits.startsWith("601200000")) return null;
  return getWhatsappInterviewerSenderAllowlist().has(e164) ? e164 : null;
}

export function isWhatsappServiceReplyConfigured(): boolean {
  const config = getWhatsappProviderConfig();
  return Boolean(
    process.env.WHATSAPP_SERVICE_REPLY_ENABLED?.trim() === "true" &&
      config &&
      isValidMessagingAccountId(config.messagingAccountId) &&
      getWhatsappInterviewerSenderAllowlist().size > 0
  );
}

export function isWhatsappLiveSendConfigured(
  notificationType: "customer_job_done" | "technician_assigned",
  recipientPhone?: string | null
): boolean {
  const config = getWhatsappProviderConfig();
  if (
    process.env.WHATSAPP_LIVE_SEND_ENABLED?.trim() !== "true" ||
    !config ||
    !isValidMessagingAccountId(config.messagingAccountId) ||
    getWhatsappTestAllowlist().size === 0
  ) {
    return false;
  }
  // When a recipient is supplied, the control is rendered only if this exact
  // server-derived destination is allowlisted. The route rechecks regardless.
  if (recipientPhone !== undefined && !isWhatsappTestRecipient(recipientPhone ?? "")) {
    return false;
  }
  return notificationType === "customer_job_done"
    ? getCustomerJobDoneTemplate() !== null
    : getTechnicianAssignmentTemplate() !== null;
}

export function normalizeProviderRecipient(rawPhone: string): string | null {
  const normalized = normalizeWhatsappRecipient(rawPhone);
  if (!normalized.ok) return null;
  const e164 = `+${normalized.e164Digits}`;
  return isWhatsappTestRecipient(e164) ? e164 : null;
}

function isValidMessagingAccountId(id: string | undefined): boolean {
  return id === undefined || /^\d+$/.test(id);
}

function providerError(payload: unknown): { code: string; title: string } {
  const error = (payload as { error?: { code?: unknown; message?: unknown; error_user_title?: unknown } })
    ?.error;
  return {
    code: typeof error?.code === "number" || typeof error?.code === "string"
      ? String(error.code)
      : "META_ERROR",
    title:
      typeof error?.error_user_title === "string"
        ? error.error_user_title.slice(0, 180)
        : typeof error?.message === "string"
          ? error.message.slice(0, 180)
          : "WhatsApp provider rejected the request.",
  };
}

/**
 * Send an approved template to an allowlisted test destination only.
 *
 * Meta does not provide a general idempotency key for this endpoint. The
 * caller must first claim the durable unique delivery row; this function never
 * retries automatically because a timeout may have accepted the message.
 */
export async function sendWhatsappText(params: {
  recipientPhone: string;
  text: string;
  fetchImpl?: typeof fetch;
}): Promise<WhatsappSendResult> {
  const config = getWhatsappProviderConfig();
  const recipient = normalizeWhatsappInterviewerSender(params.recipientPhone);
  if (!config || process.env.WHATSAPP_SERVICE_REPLY_ENABLED?.trim() !== "true") {
    return {
      ok: false,
      outcome: "failed",
      errorCode: "NOT_CONFIGURED",
      errorTitle: "WhatsApp service replies are disabled or not configured.",
    };
  }
  if (!isValidMessagingAccountId(config.messagingAccountId)) {
    return {
      ok: false,
      outcome: "failed",
      errorCode: "INVALID_MESSAGING_ACCOUNT_ID",
      errorTitle: "Configure a valid WhatsApp Messaging account ID before sending.",
    };
  }
  if (!recipient) {
    return {
      ok: false,
      outcome: "failed",
      errorCode: "SENDER_NOT_ALLOWLISTED",
      errorTitle: "Only the approved interviewer sender can receive a service reply.",
    };
  }
  const text = params.text.trim();
  if (!text || text.length > 1000) {
    return {
      ok: false,
      outcome: "failed",
      errorCode: "INVALID_REPLY_TEXT",
      errorTitle: "A service reply must contain 1–1000 characters.",
    };
  }

  const body = {
    messaging_product: "whatsapp",
    ...(config.messagingAccountId
      ? { messaging_account_id: config.messagingAccountId }
      : {}),
    to: recipient.slice(1),
    type: "text",
    text: { body: text },
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await (params.fetchImpl ?? fetch)(
      `https://graph.facebook.com/${config.graphVersion}/${config.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      }
    );
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const error = providerError(payload);
      return {
        ok: false,
        outcome: response.status >= 500 ? "unknown" : "failed",
        errorCode: error.code,
        errorTitle: error.title,
      };
    }
    const id = (payload as { messages?: Array<{ id?: unknown }> })?.messages?.[0]?.id;
    if (typeof id !== "string" || !id) {
      return {
        ok: false,
        outcome: "unknown",
        errorCode: "MISSING_MESSAGE_ID",
        errorTitle: "Provider accepted the request without a message ID.",
      };
    }
    return { ok: true, providerMessageId: id, accepted: true };
  } catch {
    return {
      ok: false,
      outcome: "unknown",
      errorCode: "PROVIDER_UNREACHABLE",
      errorTitle: "WhatsApp outcome is unknown. Check delivery status before retrying.",
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Meta rejects a template value that contains a line break, a tab or more than four spaces in a
 * row (error 132018). The order Address box is multi-line, so every run of whitespace becomes one
 * space before the value is sent. The saved order itself is not changed.
 */
export function toTemplateParameterText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export async function sendWhatsappTemplate(params: {
  recipientPhone: string;
  template: WhatsappTemplateConfig;
  parameters: string[];
  fetchImpl?: typeof fetch;
}): Promise<WhatsappSendResult> {
  const config = getWhatsappProviderConfig();
  const recipient = normalizeProviderRecipient(params.recipientPhone);
  if (!config) {
    return {
      ok: false,
      outcome: "failed",
      errorCode: "NOT_CONFIGURED",
      errorTitle: "WhatsApp Cloud API is not configured.",
    };
  }
  if (!isValidMessagingAccountId(config.messagingAccountId)) {
    return {
      ok: false,
      outcome: "failed",
      errorCode: "INVALID_MESSAGING_ACCOUNT_ID",
      errorTitle: "Configure a valid WhatsApp Messaging account ID before sending.",
    };
  }
  if (!recipient) {
    return {
      ok: false,
      outcome: "failed",
      errorCode: "RECIPIENT_NOT_ALLOWLISTED",
      errorTitle: "Only an approved test recipient can receive live demo messages.",
    };
  }
  if (params.parameters.some((value) => value.length > 500)) {
    return {
      ok: false,
      outcome: "failed",
      errorCode: "TEMPLATE_PARAMETER_TOO_LONG",
      errorTitle: "A template parameter is too long (maximum 500 characters).",
    };
  }

  const body = {
    messaging_product: "whatsapp",
    ...(config.messagingAccountId
      ? { messaging_account_id: config.messagingAccountId }
      : {}),
    to: recipient.slice(1),
    type: "template",
    template: {
      name: params.template.name,
      language: { code: params.template.language },
      components: params.parameters.length
        ? [
            {
              type: "body",
              parameters: params.parameters.map((text) => ({
                type: "text",
                text: toTemplateParameterText(text),
              })),
            },
          ]
        : [],
    },
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await (params.fetchImpl ?? fetch)(
      `https://graph.facebook.com/${config.graphVersion}/${config.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      }
    );
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const error = providerError(payload);
      return {
        ok: false,
        outcome: response.status >= 500 ? "unknown" : "failed",
        errorCode: error.code,
        errorTitle: error.title,
      };
    }
    const id = (payload as { messages?: Array<{ id?: unknown }> })?.messages?.[0]?.id;
    if (typeof id !== "string" || !id) {
      return {
        ok: false,
        outcome: "unknown",
        errorCode: "MISSING_MESSAGE_ID",
        errorTitle: "Provider accepted the request without a message ID.",
      };
    }
    return { ok: true, providerMessageId: id, accepted: true };
  } catch {
    return {
      ok: false,
      outcome: "unknown",
      errorCode: "PROVIDER_UNREACHABLE",
      errorTitle: "WhatsApp outcome is unknown. Check delivery status before retrying.",
    };
  } finally {
    clearTimeout(timeout);
  }
}

export function verifyWhatsappSignature(params: {
  rawBody: string;
  signatureHeader: string | null;
  appSecret: string;
}): boolean {
  return verifyWhatsappRawSignature({
    rawBody: Buffer.from(params.rawBody, "utf8"),
    signatureHeader: params.signatureHeader,
    appSecret: params.appSecret,
  });
}

export function verifyWhatsappRawSignature(params: {
  rawBody: Buffer;
  signatureHeader: string | null;
  appSecret: string;
}): boolean {
  if (!params.signatureHeader?.startsWith("sha256=") || !params.appSecret) return false;
  const encoded = params.signatureHeader.slice("sha256=".length);
  if (!/^[a-f0-9]{64}$/i.test(encoded)) return false;
  const supplied = Buffer.from(encoded, "hex");
  const expected = createHmac("sha256", params.appSecret).update(params.rawBody).digest();
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

/**
 * AWS relay authentication. The timestamp is signed with the unchanged body
 * and compared in constant time. Short tolerance prevents captured callbacks
 * from being replayed indefinitely; provider event IDs remain the durable
 * deduplication boundary inside Postgres.
 */
export function verifyWhatsappRelaySignature(params: {
  rawBody: Buffer;
  timestamp: string | null;
  signature: string | null;
  secret: string;
  nowSeconds?: number;
  toleranceSeconds?: number;
}): boolean {
  const timestamp = params.timestamp ?? "";
  const signature = params.signature ?? "";
  if (
    !params.secret ||
    !/^\d{10}$/.test(timestamp) ||
    !/^[a-f0-9]{64}$/.test(signature)
  ) {
    return false;
  }
  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const sentAt = Number(timestamp);
  if (!Number.isSafeInteger(sentAt) || Math.abs(now - sentAt) > (params.toleranceSeconds ?? 300)) {
    return false;
  }
  const expected = createHmac("sha256", params.secret)
    .update(`${timestamp}.`)
    .update(params.rawBody)
    .digest();
  const supplied = Buffer.from(signature, "hex");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export interface WhatsappStatusUpdate {
  eventKey: string;
  providerMessageId: string;
  phoneNumberId: string | null;
  status: "sent" | "delivered" | "read" | "failed";
  providerTimestamp: string;
  errorCode: string | null;
  errorTitle: string | null;
}

export interface WhatsappInboundMessage {
  providerMessageId: string;
  fromWaId: string | null;
  fromUserId: string | null;
  contactWaId: string | null;
  contactUserId: string | null;
  phoneNumberId: string | null;
  providerTimestamp: string;
  type: string;
  text: string | null;
}

function boundedString(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= max
    ? value
    : null;
}

function providerTimestamp(value: unknown): string {
  const present =
    (typeof value === "string" && value.trim() !== "") || typeof value === "number";
  if (!present) return new Date().toISOString();
  const seconds = Number(value);
  if (Number.isFinite(seconds)) {
    const date = new Date(seconds * 1000);
    if (Number.isFinite(date.getTime())) return date.toISOString();
  }
  return new Date().toISOString();
}

/**
 * Optional defense-in-depth for multi-number Meta apps. If the outbound
 * provider number is configured, an inbound service test must have arrived on
 * that same business number. AWS's ExpectedPhoneNumberId filter is the first
 * boundary; this check protects direct Meta delivery too.
 */
export function isWhatsappInboundForConfiguredNumber(
  message: Pick<WhatsappInboundMessage, "phoneNumberId">
): boolean {
  // Webhook receive-only configuration must not depend on an outbound access
  // token being present. Match the same server-side business number directly.
  const expected = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  if (!expected) return true;
  return message.phoneNumberId === expected;
}

/**
 * Parse inbound messages for the short-lived service-reply test. The complete
 * payload is handled in memory; callers persist only code/session metadata.
 * Ordinary non-test messages remain unpersisted.
 */
export function parseWhatsappInboundMessages(payload: unknown): WhatsappInboundMessage[] {
  const messages: WhatsappInboundMessage[] = [];
  const entries = (payload as { entry?: unknown[] })?.entry;
  if (!Array.isArray(entries)) return messages;
  for (const entry of entries) {
    const changes = (entry as { changes?: unknown[] })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      const value = (change as {
        value?: {
          metadata?: { phone_number_id?: unknown };
          contacts?: Array<{ wa_id?: unknown; user_id?: unknown }>;
          messages?: unknown[];
        };
      })?.value;
      if (!Array.isArray(value?.messages)) continue;
      for (const raw of value.messages) {
        const message = raw as {
          id?: unknown;
          from?: unknown;
          from_user_id?: unknown;
          timestamp?: unknown;
          type?: unknown;
          text?: { body?: unknown };
        };
        if (typeof message.id !== "string" || message.id.length > 220) continue;
        const messageProviderTimestamp = providerTimestamp(message.timestamp);
        const contact =
          value.contacts?.find(
            (candidate) =>
              typeof message.from === "string" && candidate?.wa_id === message.from
          ) ?? value.contacts?.[0];
        messages.push({
          providerMessageId: message.id,
          fromWaId: boundedString(message.from, 32),
          fromUserId: boundedString(message.from_user_id, 128),
          contactWaId: boundedString(contact?.wa_id, 32),
          contactUserId: boundedString(contact?.user_id, 128),
          phoneNumberId: boundedString(value.metadata?.phone_number_id, 32),
          providerTimestamp: messageProviderTimestamp,
          type: boundedString(message.type, 32) ?? "unknown",
          text: message.type === "text" ? boundedString(message.text?.body, 4096) : null,
        });
      }
    }
  }
  return messages;
}

/**
 * Extract a test code only from an explicit `SEJUK <CODE>` / `SEJUK: <CODE>`
 * style message. The code must match an existing session; unknown senders'
 * ordinary message text is ignored.
 */
export function parseWhatsappTestCode(text: string | null): string | null {
  if (!text) return null;
  // Strict on purpose: only an explicit "SEJUK <CODE>" message counts as a test code.
  const match = /^\s*sejuk(?:\s+test)?(?:\s*[:#-]\s*|\s+)([a-z0-9]{6,10})\s*$/i.exec(text);
  return match?.[1] ? match[1].toUpperCase() : null;
}

/** Parse only statuses; inbound customer messages are deliberately ignored. */
export function parseWhatsappStatusUpdates(payload: unknown): WhatsappStatusUpdate[] {
  const updates: WhatsappStatusUpdate[] = [];
  const entries = (payload as { entry?: unknown[] })?.entry;
  if (!Array.isArray(entries)) return updates;
  for (const entry of entries) {
    const changes = (entry as { changes?: unknown[] })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      const value = (change as {
        value?: { metadata?: { phone_number_id?: unknown }; statuses?: unknown[] };
      })?.value;
      if (!value || !Array.isArray(value.statuses)) continue;
      const statuses = value.statuses;
      for (const raw of statuses) {
        const status = raw as {
          id?: unknown;
          status?: unknown;
          timestamp?: unknown;
          errors?: Array<{ code?: unknown; title?: unknown }>;
        };
        if (
          typeof status.id !== "string" ||
          !["sent", "delivered", "read", "failed"].includes(String(status.status))
        ) {
          continue;
        }
        const statusProviderTimestamp = providerTimestamp(status.timestamp);
        updates.push({
          eventKey: `${status.id}:${String(status.status)}:${String(status.timestamp ?? "")}`,
          providerMessageId: status.id,
          phoneNumberId: boundedString(value.metadata?.phone_number_id, 32),
          status: String(status.status) as WhatsappStatusUpdate["status"],
          providerTimestamp: statusProviderTimestamp,
          errorCode:
            status.errors?.[0]?.code !== undefined ? String(status.errors[0].code) : null,
          errorTitle:
            typeof status.errors?.[0]?.title === "string"
              ? status.errors[0].title.slice(0, 180)
              : null,
        });
      }
    }
  }
  return updates;
}
