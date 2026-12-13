import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createSupabaseServiceClient } from "@/lib/supabase/service";
import {
  getWhatsappWebhookConfig,
  isWhatsappInboundForConfiguredNumber,
  parseWhatsappInboundMessages,
  parseWhatsappStatusUpdates,
  verifyWhatsappRawSignature,
  verifyWhatsappRelaySignature,
} from "@/lib/notifications/meta-whatsapp";
import { processWhatsappInboundTest } from "@/lib/notifications/whatsapp-test";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Meta webhook verification-token handshake. */
export async function GET(request: NextRequest) {
  const config = getWhatsappWebhookConfig();
  const mode = request.nextUrl.searchParams.get("hub.mode");
  const token = request.nextUrl.searchParams.get("hub.verify_token") ?? "";
  const challenge = request.nextUrl.searchParams.get("hub.challenge");
  const suppliedToken = Buffer.from(token);
  const expectedToken = Buffer.from(config?.verifyToken ?? "");
  const tokenValid =
    Boolean(config?.verifyToken) &&
    suppliedToken.length === expectedToken.length &&
    timingSafeEqual(suppliedToken, expectedToken);
  if (config?.verifyToken && mode === "subscribe" && challenge && tokenValid) {
    return new NextResponse(challenge, {
      status: 200,
      headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" },
    });
  }
  return NextResponse.json({ error: "Webhook verification failed." }, { status: 403 });
}

/**
 * Public only after raw-body Meta or AWS-relay authentication. Payload bytes
 * are parsed in memory. Status callbacks persist durable provider states.
 * Inbound messages are matched against a short-lived test code; ordinary
 * message content is never stored.
 */
export async function POST(request: NextRequest) {
  const config = getWhatsappWebhookConfig();
  const relaySecret = process.env.WHATSAPP_WEBHOOK_RELAY_SECRET?.trim() ?? "";
  if (!config?.appSecret && !relaySecret) {
    return NextResponse.json({ error: "Webhook is not configured." }, { status: 503 });
  }
  const rawBody = Buffer.from(await request.arrayBuffer());
  if (rawBody.length > 256_000) {
    return NextResponse.json({ error: "Payload too large." }, { status: 413 });
  }
  const metaSignatureValid = Boolean(
    config?.appSecret &&
      verifyWhatsappRawSignature({
        rawBody,
        signatureHeader: request.headers.get("x-hub-signature-256"),
        appSecret: config.appSecret,
      })
  );
  const relaySignatureValid =
    relaySecret.length > 0 &&
    verifyWhatsappRelaySignature({
      rawBody,
      timestamp: request.headers.get("x-sejukops-relay-timestamp"),
      signature: request.headers.get("x-sejukops-relay-signature"),
      secret: relaySecret,
    });
  if (!metaSignatureValid && !relaySignatureValid) {
    return NextResponse.json({ error: "Invalid webhook signature." }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
  }

  const updates = parseWhatsappStatusUpdates(payload).filter((update) =>
    isWhatsappInboundForConfiguredNumber(update)
  );
  const inbound = parseWhatsappInboundMessages(payload).filter((message) =>
    isWhatsappInboundForConfiguredNumber(message)
  );

  try {
    const service = createSupabaseServiceClient();
    for (const update of updates) {
      const { error } = await service.rpc("record_whatsapp_webhook" as never, {
        p_event_key: update.eventKey,
        p_provider_message_id: update.providerMessageId,
        p_status: update.status,
        p_provider_timestamp: update.providerTimestamp,
        p_error_code: update.errorCode,
        p_error_title: update.errorTitle,
      } as never);
      if (error) throw error;

      // The test reply uses the same signed delivery evidence. The RPC only
      // updates a matching test-session provider ID; Job Done IDs are ignored.
      const testStatus = await service.rpc("record_whatsapp_test_status" as never, {
        p_provider_message_id: update.providerMessageId,
        p_status: update.status,
        p_provider_timestamp: update.providerTimestamp,
        p_error_code: update.errorCode,
        p_error_title: update.errorTitle,
      } as never);
      if (testStatus.error) throw testStatus.error;
    }

    const tested = [];
    for (const message of inbound) {
      tested.push(await processWhatsappInboundTest(message));
    }

    return NextResponse.json(
      {
        received: true,
        statuses: updates.length,
        inbound: inbound.length,
        serviceReplies: tested.filter((result) => result.status === "accepted").length,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    // The durable AWS queue owns retry for relay mode. Direct Meta callbacks
    // also receive a failure rather than a false acknowledgement.
    return NextResponse.json(
      { error: "Could not persist webhook event." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}