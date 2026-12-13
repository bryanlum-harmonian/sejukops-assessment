import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getWhatsappInterviewerSenderAllowlist,
  getWhatsappTestAllowlist,
  isWhatsappLiveSendConfigured,
  isWhatsappServiceReplyConfigured,
  isWhatsappTestRecipient,
  normalizeProviderRecipient,
  normalizeWhatsappInterviewerSender,
  parseWhatsappInboundMessages,
  parseWhatsappTestCode,
  sendWhatsappTemplate,
  sendWhatsappText,
  verifyWhatsappRawSignature,
  verifyWhatsappRelaySignature,
} from "@/lib/notifications/meta-whatsapp";

function relaySignature(rawBody: Buffer, secret: string, timestamp: string): string {
  return createHmac("sha256", secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest("hex");
}

const ENV_KEYS = [
  "WHATSAPP_ACCESS_TOKEN",
  "WHATSAPP_PHONE_NUMBER_ID",
  "WHATSAPP_MESSAGING_ACCOUNT_ID",
  "WHATSAPP_APP_SECRET",
  "WHATSAPP_VERIFY_TOKEN",
  "WHATSAPP_WEBHOOK_RELAY_SECRET",
  "WHATSAPP_CUSTOMER_JOB_DONE_TEMPLATE",
  "WHATSAPP_TECHNICIAN_ASSIGNMENT_TEMPLATE",
  "WHATSAPP_TEMPLATE_LANGUAGE",
  "WHATSAPP_TEST_RECIPIENT_ALLOWLIST",
  "WHATSAPP_INTERVIEWER_SENDER_ALLOWLIST",
  "WHATSAPP_SERVICE_REPLY_ENABLED",
  "WHATSAPP_LIVE_SEND_ENABLED",
] as const;

function configure(overrides: Record<string, string> = {}) {
  const values: Record<string, string> = {
    WHATSAPP_ACCESS_TOKEN: "test-token",
    WHATSAPP_PHONE_NUMBER_ID: "123456789",
    WHATSAPP_APP_SECRET: "test-secret",
    WHATSAPP_VERIFY_TOKEN: "test-verify",
    WHATSAPP_CUSTOMER_JOB_DONE_TEMPLATE: "sejukops_job_done",
    WHATSAPP_TECHNICIAN_ASSIGNMENT_TEMPLATE: "sejukops_assignment",
    WHATSAPP_TEMPLATE_LANGUAGE: "en_US",
    WHATSAPP_TEST_RECIPIENT_ALLOWLIST: "+60129990000",
    WHATSAPP_INTERVIEWER_SENDER_ALLOWLIST: "+60129990000",
    WHATSAPP_SERVICE_REPLY_ENABLED: "false",
    WHATSAPP_LIVE_SEND_ENABLED: "true",
    ...overrides,
  };
  for (const key of ENV_KEYS) vi.stubEnv(key, values[key] ?? "");
}

describe("WhatsApp live test-send configuration", () => {
  beforeEach(() => configure());
  afterEach(() => vi.unstubAllEnvs());

  it("normalizes only valid non-synthetic allowlisted recipients", () => {
    configure({
      WHATSAPP_TEST_RECIPIENT_ALLOWLIST:
        "+60129990000, 0123456789, +60120000001, invalid, +14155552671",
    });
    expect([...getWhatsappTestAllowlist()].sort()).toEqual([
      "+14155552671",
      "+60123456789",
      "+60129990000",
    ]);
    expect(isWhatsappTestRecipient("+6012-999 0000")).toBe(true);
    expect(isWhatsappTestRecipient("+60120000001")).toBe(false);
    expect(normalizeProviderRecipient("+60129990001")).toBeNull();
    expect(normalizeProviderRecipient("+60120000002")).toBeNull();
  });

  it("requires explicit enablement, provider config, allowlist and an approved template", () => {
    expect(isWhatsappLiveSendConfigured("customer_job_done")).toBe(true);
    expect(isWhatsappLiveSendConfigured("technician_assigned")).toBe(true);
    expect(isWhatsappLiveSendConfigured("customer_job_done", "+6012-999 0000")).toBe(true);
    expect(isWhatsappLiveSendConfigured("customer_job_done", "+60129990001")).toBe(false);
    expect(isWhatsappLiveSendConfigured("customer_job_done", null)).toBe(false);

    configure({ WHATSAPP_LIVE_SEND_ENABLED: "false" });
    expect(isWhatsappLiveSendConfigured("customer_job_done")).toBe(false);

    configure({ WHATSAPP_TEST_RECIPIENT_ALLOWLIST: "+60120000001" });
    expect(isWhatsappLiveSendConfigured("customer_job_done")).toBe(false);

    configure({ WHATSAPP_CUSTOMER_JOB_DONE_TEMPLATE: "" });
    expect(isWhatsappLiveSendConfigured("customer_job_done")).toBe(false);
    expect(isWhatsappLiveSendConfigured("technician_assigned")).toBe(true);

    configure({ WHATSAPP_ACCESS_TOKEN: "" });
    expect(isWhatsappLiveSendConfigured("technician_assigned")).toBe(false);
  });

  it("does not call Meta when configuration or allowlist checks fail", async () => {
    const fetchImpl = vi.fn();
    configure({ WHATSAPP_ACCESS_TOKEN: "" });
    const unconfigured = await sendWhatsappTemplate({
      recipientPhone: "+60129990000",
      template: { name: "sejukops_job_done", language: "en_US" },
      parameters: ["Ahmad", "ORDER1000", "12 Dec 2026"],
      fetchImpl,
    });
    expect(unconfigured).toMatchObject({ ok: false, errorCode: "NOT_CONFIGURED" });

    configure();
    const denied = await sendWhatsappTemplate({
      recipientPhone: "+60129990001",
      template: { name: "sejukops_job_done", language: "en_US" },
      parameters: ["Ahmad", "ORDER1000", "12 Dec 2026"],
      fetchImpl,
    });
    expect(denied).toMatchObject({ ok: false, errorCode: "RECIPIENT_NOT_ALLOWLISTED" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    { setting: "", expectedAccountId: undefined },
    { setting: "  987654321001  ", expectedAccountId: "987654321001" },
  ])(
    "includes the configured Messaging account only when specified ($setting)",
    async ({ setting, expectedAccountId }) => {
      configure({ WHATSAPP_MESSAGING_ACCOUNT_ID: setting });
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
        Response.json({ messages: [{ id: "wamid.test" }] })
      );

      const result = await sendWhatsappTemplate({
        recipientPhone: "+60129990000",
        template: { name: "sejukops_job_done", language: "en_US" },
        parameters: [],
        fetchImpl,
      });

      expect(result).toEqual({ ok: true, providerMessageId: "wamid.test", accepted: true });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      const request = fetchImpl.mock.calls[0][1];
      expect(request?.method).toBe("POST");
      expect(JSON.parse(String(request?.body))).toEqual({
        messaging_product: "whatsapp",
        ...(expectedAccountId ? { messaging_account_id: expectedAccountId } : {}),
        to: "60129990000",
        type: "template",
        template: { name: "sejukops_job_done", language: { code: "en_US" }, components: [] },
      });
    }
  );

  it("blocks sends for malformed Messaging account IDs without falling back to Meta inference", async () => {
    configure({ WHATSAPP_MESSAGING_ACCOUNT_ID: "not-an-account-id" });
    const fetchImpl = vi.fn<typeof fetch>();

    expect(isWhatsappLiveSendConfigured("customer_job_done", "+60129990000")).toBe(false);
    const result = await sendWhatsappTemplate({
      recipientPhone: "+60129990000",
      template: { name: "sejukops_job_done", language: "en_US" },
      parameters: [],
      fetchImpl,
    });
    expect(result).toMatchObject({ ok: false, outcome: "failed", errorCode: "INVALID_MESSAGING_ACCOUNT_ID" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("parses inbound text separately and requires an explicit test code", () => {
    const payload = {
      entry: [{
        changes: [{
          value: {
            metadata: { phone_number_id: "123456789" },
            contacts: [{ wa_id: "60129990000", user_id: "MY.user" }],
            messages: [{
              id: "wamid.inbound",
              from: "60129990000",
              from_user_id: "MY.user",
              timestamp: "1760000000",
              type: "text",
              text: { body: "SEJUK ABCD2345" },
            }],
          },
        }],
      }],
    };
    expect(parseWhatsappInboundMessages(payload)).toEqual([
      expect.objectContaining({
        providerMessageId: "wamid.inbound",
        fromWaId: "60129990000",
        fromUserId: "MY.user",
        phoneNumberId: "123456789",
        type: "text",
        text: "SEJUK ABCD2345",
      }),
    ]);
    expect(parseWhatsappTestCode("sejuk: abcd2345")).toBe("ABCD2345");
    expect(parseWhatsappTestCode("sejukservice")).toBeNull();
    expect(parseWhatsappTestCode("ordinary conversation text")).toBeNull();
    expect(parseWhatsappTestCode("SEJUK ABC")).toBeNull();
  });

  it("falls back safely for missing provider timestamps", () => {
    const payload = {
      entry: [{
        changes: [{
          value: {
            messages: [{
              id: "wamid.no-timestamp",
              from: "60129990000",
              type: "text",
              text: { body: "SEJUK ABCD2345" },
            }],
          },
        }],
      }],
    };
    const before = Date.now();
    const [message] = parseWhatsappInboundMessages(payload);
    expect(Date.parse(message.providerTimestamp)).toBeGreaterThanOrEqual(before - 1000);
  });

  it("keeps interviewer senders separate from Job Done recipients", () => {
    configure({
      WHATSAPP_TEST_RECIPIENT_ALLOWLIST: "+60129990000",
      WHATSAPP_INTERVIEWER_SENDER_ALLOWLIST: "+60128880000",
    });
    expect([...getWhatsappInterviewerSenderAllowlist()]).toEqual(["+60128880000"]);
    expect(normalizeWhatsappInterviewerSender("+6012-888 0000")).toBe("+60128880000");
    expect(normalizeWhatsappInterviewerSender("60128880000")).toBe("+60128880000");
    expect(normalizeWhatsappInterviewerSender("0128880000")).toBe("+60128880000");
    expect(normalizeWhatsappInterviewerSender("+60129990000")).toBeNull();
    expect(isWhatsappServiceReplyConfigured()).toBe(false);

    configure({
      WHATSAPP_INTERVIEWER_SENDER_ALLOWLIST: "+60128880000",
      WHATSAPP_SERVICE_REPLY_ENABLED: "true",
    });
    expect(isWhatsappServiceReplyConfigured()).toBe(true);
  });

  it("sends a bounded free-form reply only to the verified interviewer sender", async () => {
    configure({
      WHATSAPP_INTERVIEWER_SENDER_ALLOWLIST: "+60128880000",
      WHATSAPP_SERVICE_REPLY_ENABLED: "true",
      WHATSAPP_LIVE_SEND_ENABLED: "false",
      WHATSAPP_MESSAGING_ACCOUNT_ID: "1234567890",
    });
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({ messages: [{ id: "wamid.service-reply" }] })
    );
    const result = await sendWhatsappText({
      recipientPhone: "+6012-888 0000",
      text: "Service test reply",
      fetchImpl,
    });
    expect(result).toEqual({
      ok: true,
      providerMessageId: "wamid.service-reply",
      accepted: true,
    });
    const request = fetchImpl.mock.calls[0][1];
    expect(JSON.parse(String(request?.body))).toEqual({
      messaging_product: "whatsapp",
      messaging_account_id: "1234567890",
      to: "60128880000",
      type: "text",
      text: { body: "Service test reply" },
    });

    const deniedFetch = vi.fn<typeof fetch>();
    const denied = await sendWhatsappText({
      recipientPhone: "+60129990000",
      text: "Must not send",
      fetchImpl: deniedFetch,
    });
    expect(denied).toMatchObject({ ok: false, errorCode: "SENDER_NOT_ALLOWLISTED" });
    expect(deniedFetch).not.toHaveBeenCalled();
  });

  it("rejects malformed hex signatures instead of throwing", () => {
    const rawBody = Buffer.from("{}");
    expect(
      verifyWhatsappRawSignature({
        rawBody,
        signatureHeader: "sha256=not-hex",
        appSecret: "meta-secret",
      })
    ).toBe(false);
  });

  it("authenticates AWS relay callbacks with a short-lived raw-body signature", () => {
    const rawBody = Buffer.from('{"object":"whatsapp_business_account"}');
    const timestamp = "1760000000";
    const secret = "relay-secret-for-unit-tests";
    const signature = relaySignature(rawBody, secret, timestamp);

    expect(
      verifyWhatsappRelaySignature({
        rawBody,
        secret,
        timestamp,
        signature,
        nowSeconds: 1760000010,
      })
    ).toBe(true);
    expect(
      verifyWhatsappRelaySignature({
        rawBody: Buffer.from('{"object":"tampered"}'),
        secret,
        timestamp,
        signature,
        nowSeconds: 1760000010,
      })
    ).toBe(false);
    expect(
      verifyWhatsappRelaySignature({
        rawBody,
        secret,
        timestamp,
        signature,
        nowSeconds: 1760000400,
      })
    ).toBe(false);
  });

  it("verifies direct Meta callbacks against the exact raw body", () => {
    const rawBody = Buffer.from('{"entry":[{"id":"1"}]}');
    const secret = "meta-secret";
    const signature = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
    expect(
      verifyWhatsappRawSignature({ rawBody, signatureHeader: signature, appSecret: secret })
    ).toBe(true);
    expect(
      verifyWhatsappRawSignature({
        rawBody: Buffer.from('{"entry":[{"id":"2"}]}'),
        signatureHeader: signature,
        appSecret: secret,
      })
    ).toBe(false);
  });

  it("treats provider 5xx and malformed success responses as unknown", async () => {
    const serverError = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 500, message: "Provider error" } }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      })
    );
    expect(
      await sendWhatsappTemplate({
        recipientPhone: "+60129990000",
        template: { name: "sejukops_job_done", language: "en_US" },
        parameters: [],
        fetchImpl: serverError,
      })
    ).toMatchObject({ ok: false, outcome: "unknown", errorCode: "500" });

    const noId = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ messages: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    expect(
      await sendWhatsappTemplate({
        recipientPhone: "+60129990000",
        template: { name: "sejukops_job_done", language: "en_US" },
        parameters: [],
        fetchImpl: noId,
      })
    ).toMatchObject({ ok: false, outcome: "unknown", errorCode: "MISSING_MESSAGE_ID" });
  });
});
