import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DEMO_EMAILS,
  isIntegrationConfigured,
  serviceClient,
  signInAs,
} from "./helpers";

const enabled = isIntegrationConfigured();
const codes: string[] = [];

function testCode(): string {
  return crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase();
}

function testSender(): string {
  const random = new Uint32Array(1);
  crypto.getRandomValues(random);
  return `60129${String(random[0] % 10_000_000).padStart(7, "0")}`;
}

describe.skipIf(!enabled)("WhatsApp interviewer service-test persistence", () => {
  let admin: SupabaseClient;
  let service: SupabaseClient;

  beforeAll(async () => {
    admin = await signInAs(DEMO_EMAILS.admin);
    service = serviceClient();
  });

  afterAll(async () => {
    if (codes.length) {
      await service.from("whatsapp_test_sessions").delete().in("code", codes);
    }
  });

  it("claims one reply, deduplicates inbound retries, and preserves delivery evidence", async () => {
    const code = testCode();
    codes.push(code);
    const inboundId = `wamid.inbound-${crypto.randomUUID()}`;
    const providerMessageId = `wamid.reply-${crypto.randomUUID()}`;
    const sender = testSender();

    const created = await admin.rpc(
      "create_whatsapp_test_session" as never,
      {
        p_code: code,
        p_expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
      } as never
    );
    expect(created.error).toBeNull();
    const sessionId = (created.data as { id: string }).id;

    const recorded = await service.rpc(
      "record_whatsapp_inbound_test" as never,
      {
        p_provider_message_id: inboundId,
        p_code: code,
        p_sender_wa_id: sender,
        p_sender_user_id: "MY.test-user",
        p_provider_timestamp: new Date().toISOString(),
        p_reply_allowed: true,
        p_unsupported_reason: null,
      } as never
    );
    expect(recorded.error).toBeNull();
    expect(recorded.data).toMatchObject({
      id: sessionId,
      status: "received",
      sender_wa_id: sender,
      inbound_message_id: inboundId,
    });

    // A Meta retry returns the original row and cannot claim another send.
    const duplicate = await service.rpc(
      "record_whatsapp_inbound_test" as never,
      {
        p_provider_message_id: inboundId,
        p_code: code,
        p_sender_wa_id: sender,
        p_sender_user_id: "MY.test-user",
        p_provider_timestamp: new Date().toISOString(),
        p_reply_allowed: true,
        p_unsupported_reason: null,
      } as never
    );
    expect(duplicate.error).toBeNull();
    expect((duplicate.data as { id: string }).id).toBe(sessionId);

    const claimed = await service.rpc(
      "claim_whatsapp_test_reply" as never,
      { p_session_id: sessionId } as never
    );
    expect(claimed.error).toBeNull();
    expect(claimed.data).toMatchObject({ id: sessionId, status: "sending" });

    const secondClaim = await service.rpc(
      "claim_whatsapp_test_reply" as never,
      { p_session_id: sessionId } as never
    );
    expect(secondClaim.error).toBeNull();
    expect((secondClaim.data as { id: string | null } | null)?.id ?? null).toBeNull();

    const result = await service.rpc(
      "record_whatsapp_test_reply_result" as never,
      {
        p_session_id: sessionId,
        p_status: "accepted",
        p_provider_message_id: providerMessageId,
        p_error_code: null,
        p_error_title: null,
      } as never
    );
    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({
      status: "accepted",
      reply_status: "accepted",
      reply_provider_message_id: providerMessageId,
    });

    const delivered = await service.rpc(
      "record_whatsapp_test_status" as never,
      {
        p_provider_message_id: providerMessageId,
        p_status: "delivered",
        p_provider_timestamp: new Date().toISOString(),
        p_error_code: null,
        p_error_title: null,
      } as never
    );
    expect(delivered.error).toBeNull();
    expect(delivered.data).toBe(sessionId);

    const stored = await admin
      .from("whatsapp_test_sessions")
      .select("status, reply_status")
      .eq("id", sessionId)
      .single();
    expect(stored.data).toMatchObject({ status: "delivered", reply_status: "delivered" });

    // This is deliberately a separate concern from Job Done delivery. The
    // entire test flow must not create an order/template delivery row.
    const deliveries = await service
      .from("whatsapp_deliveries")
      .select("id")
      .eq("recipient_phone", `+${sender}`);
    expect(deliveries.error).toBeNull();
    expect(deliveries.data).toEqual([]);
  });

  it("blocks non-allowlisted and synthetic senders without sending", async () => {
    for (const sender of ["+60129990001", "60120000001"]) {
      const code = testCode();
      codes.push(code);
      await admin.rpc(
        "create_whatsapp_test_session" as never,
        {
          p_code: code,
          p_expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
        } as never
      );
      const recorded = await service.rpc(
        "record_whatsapp_inbound_test" as never,
        {
          p_provider_message_id: `wamid.blocked-${crypto.randomUUID()}`,
          p_code: code,
          p_sender_wa_id: sender.replace(/\D/g, ""),
          p_sender_user_id: null,
          p_provider_timestamp: new Date().toISOString(),
          p_reply_allowed: false,
          p_unsupported_reason: "Sender is not approved for this test.",
        } as never
      );
      expect(recorded.error).toBeNull();
      expect(recorded.data).toMatchObject({ status: "unsupported" });
      const claim = await service.rpc(
        "claim_whatsapp_test_reply" as never,
        { p_session_id: (recorded.data as { id: string }).id } as never
      );
      expect((claim.data as { id: string | null } | null)?.id ?? null).toBeNull();
    }
  });

  it("does not match unknown codes or expired sessions", async () => {
    const unmatched = await service.rpc(
      "record_whatsapp_inbound_test" as never,
      {
        p_provider_message_id: `wamid.no-code-${crypto.randomUUID()}`,
        p_code: testCode(),
        p_sender_wa_id: "60129990000",
        p_sender_user_id: null,
        p_provider_timestamp: new Date().toISOString(),
        p_reply_allowed: true,
        p_unsupported_reason: null,
      } as never
    );
    expect(unmatched.error).toBeNull();
    expect((unmatched.data as { id: string | null } | null)?.id ?? null).toBeNull();

    const code = testCode();
    codes.push(code);
    await admin.rpc(
      "create_whatsapp_test_session" as never,
      {
        p_code: code,
        p_expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
      } as never
    );
    await service
      .from("whatsapp_test_sessions")
      .update({
        expires_at: new Date(Date.now() - 60_000).toISOString(),
        created_at: new Date(Date.now() - 10 * 60_000).toISOString(),
      })
      .eq("code", code);
    const expired = await service.rpc(
      "record_whatsapp_inbound_test" as never,
      {
        p_provider_message_id: `wamid.expired-${crypto.randomUUID()}`,
        p_code: code,
        p_sender_wa_id: "60129990000",
        p_sender_user_id: null,
        p_provider_timestamp: new Date().toISOString(),
        p_reply_allowed: true,
        p_unsupported_reason: null,
      } as never
    );
    expect((expired.data as { id: string | null } | null)?.id ?? null).toBeNull();
  });

  it("does not claim a reply outside Meta's 24-hour service window", async () => {
    const code = testCode();
    codes.push(code);
    const created = await admin.rpc(
      "create_whatsapp_test_session" as never,
      {
        p_code: code,
        p_expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
      } as never
    );
    const sessionId = (created.data as { id: string }).id;
    await service.rpc(
      "record_whatsapp_inbound_test" as never,
      {
        p_provider_message_id: `wamid.stale-${crypto.randomUUID()}`,
        p_code: code,
        p_sender_wa_id: testSender(),
        p_sender_user_id: null,
        p_provider_timestamp: new Date(Date.now() - 24 * 60 * 60_000 - 60_000).toISOString(),
        p_reply_allowed: true,
        p_unsupported_reason: null,
      } as never
    );
    const claim = await service.rpc(
      "claim_whatsapp_test_reply" as never,
      { p_session_id: sessionId } as never
    );
    expect(claim.error).toBeNull();
    expect(claim.data).toMatchObject({
      id: sessionId,
      status: "expired",
      reply_error_code: "SERVICE_WINDOW_CLOSED",
      reply_provider_message_id: null,
    });
    const secondClaim = await service.rpc(
      "claim_whatsapp_test_reply" as never,
      { p_session_id: sessionId } as never
    );
    expect(secondClaim.error).toBeNull();
    expect((secondClaim.data as { id: string | null } | null)?.id ?? null).toBeNull();
  });

  it("does not permit browser roles to call service-only RPCs", async () => {
    const denied = await admin.rpc(
      "claim_whatsapp_test_reply" as never,
      { p_session_id: crypto.randomUUID() } as never
    );
    expect(denied.error).not.toBeNull();

    const expired = await service.rpc("expire_whatsapp_test_sessions" as never);
    expect(expired.error).not.toBeNull();
  });
});