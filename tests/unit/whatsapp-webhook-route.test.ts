import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { rpc, processInbound } = vi.hoisted(() => ({
  rpc: vi.fn(),
  processInbound: vi.fn(),
}));

vi.mock("@/lib/supabase/service", () => ({
  createSupabaseServiceClient: () => ({ rpc }),
}));
vi.mock("@/lib/notifications/whatsapp-test", () => ({
  processWhatsappInboundTest: processInbound,
}));

import { POST } from "@/app/api/webhooks/whatsapp/route";

const APP_SECRET = "meta-test-secret";
const RELAY_SECRET = "relay-test-secret-that-is-long-enough";

function signature(body: Buffer, secret = APP_SECRET): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

function relaySignature(body: Buffer, timestamp: string): string {
  return createHmac("sha256", RELAY_SECRET)
    .update(`${timestamp}.`)
    .update(body)
    .digest("hex");
}

function request(body: Buffer, headers: Record<string, string>): NextRequest {
  return new NextRequest("https://sejukops.example/api/webhooks/whatsapp", {
    method: "POST",
    headers,
    body: new Uint8Array(body),
  });
}

const statusBody = Buffer.from(JSON.stringify({
  object: "whatsapp_business_account",
  entry: [{
    changes: [{
      value: {
        metadata: { phone_number_id: "123456789" },
        statuses: [{ id: "wamid.test", status: "delivered", timestamp: "1760000000" }],
      },
    }],
  }],
}));

const inboundBody = Buffer.from(JSON.stringify({
  object: "whatsapp_business_account",
  entry: [{
    changes: [{
      value: {
        metadata: { phone_number_id: "123456789" },
        contacts: [{ wa_id: "60129990000" }],
        messages: [{
          id: "wamid.inbound",
          from: "60129990000",
          timestamp: "1760000000",
          type: "text",
          text: { body: "SEJUK ABCD2345" },
        }],
      },
    }],
  }],
}));

describe("WhatsApp webhook route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("WHATSAPP_APP_SECRET", APP_SECRET);
    vi.stubEnv("WHATSAPP_VERIFY_TOKEN", "verify-token");
    vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "123456789");
    vi.stubEnv("WHATSAPP_WEBHOOK_RELAY_SECRET", "");
    rpc.mockResolvedValue({ data: null, error: null });
    processInbound.mockResolvedValue({
      matched: true,
      sessionId: "session-1",
      status: "accepted",
      duplicate: false,
    });
  });

  it("rejects unsigned, tampered and spoofed callbacks before persistence", async () => {
    const unsigned = await POST(request(statusBody, {}));
    expect(unsigned.status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();

    const tampered = await POST(
      request(Buffer.from("{}"), { "x-hub-signature-256": signature(statusBody) })
    );
    expect(tampered.status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("accepts direct Meta raw-body signatures and persists statuses", async () => {
    const response = await POST(
      request(statusBody, { "x-hub-signature-256": signature(statusBody) })
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ received: true, statuses: 1, inbound: 0 });
    expect(rpc).toHaveBeenCalledWith(
      "record_whatsapp_webhook",
      expect.objectContaining({
        p_provider_message_id: "wamid.test",
        p_status: "delivered",
      })
    );
    expect(rpc).toHaveBeenCalledWith(
      "record_whatsapp_test_status",
      expect.objectContaining({
        p_provider_message_id: "wamid.test",
        p_status: "delivered",
      })
    );
  });

  it("ignores signed statuses for another configured business number", async () => {
    const body = Buffer.from(JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{
        changes: [{
          value: {
            metadata: { phone_number_id: "999999999" },
            statuses: [{ id: "wamid.other", status: "delivered", timestamp: "1760000000" }],
          },
        }],
      }],
    }));
    const response = await POST(
      request(body, { "x-hub-signature-256": signature(body) })
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ received: true, statuses: 0 });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("accepts a fresh AWS relay signature and rejects expired/tampered relay requests", async () => {
    vi.stubEnv("WHATSAPP_WEBHOOK_RELAY_SECRET", RELAY_SECRET);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const relayHeaders = {
      "x-hub-signature-256": signature(inboundBody),
      "x-sejukops-relay-timestamp": timestamp,
      "x-sejukops-relay-signature": relaySignature(inboundBody, timestamp),
    };
    const ok = await POST(request(inboundBody, relayHeaders));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ inbound: 1, serviceReplies: 1 });
    expect(processInbound).toHaveBeenCalledWith(
      expect.objectContaining({
        providerMessageId: "wamid.inbound",
        fromWaId: "60129990000",
        text: "SEJUK ABCD2345",
      })
    );

    const expiredTimestamp = String(Number(timestamp) - 400);
    const expired = await POST(
      request(inboundBody, {
        "x-sejukops-relay-timestamp": expiredTimestamp,
        "x-sejukops-relay-signature": relaySignature(inboundBody, expiredTimestamp),
      })
    );
    expect(expired.status).toBe(401);

    const tampered = await POST(
      request(Buffer.from("{}"), {
        "x-sejukops-relay-timestamp": timestamp,
        "x-sejukops-relay-signature": relaySignature(inboundBody, timestamp),
      })
    );
    expect(tampered.status).toBe(401);
  });

  it("ignores non-test inbound messages without storing their content", async () => {
    processInbound.mockResolvedValue({
      matched: false,
      sessionId: null,
      status: null,
      duplicate: false,
    });
    const body = Buffer.from(JSON.stringify({
      entry: [{
        changes: [{
          value: {
            metadata: { phone_number_id: "123456789" },
            messages: [{
              id: "wamid.ordinary",
              from: "60129990000",
              timestamp: "1760000000",
              type: "text",
              text: { body: "Hello, what are your hours?" },
            }],
          },
        }],
      }],
    }));
    const response = await POST(
      request(body, { "x-hub-signature-256": signature(body) })
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ inbound: 1, serviceReplies: 0 });
    expect(rpc).not.toHaveBeenCalled();
  });
});