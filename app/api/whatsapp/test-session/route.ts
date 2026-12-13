import { NextResponse } from "next/server";
import { getCurrentProfile, mapRpcError } from "@/lib/auth/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { queryRows } from "@/lib/data/rpc";
import {
  generateWhatsappTestCode,
  type WhatsappTestSessionRow,
} from "@/lib/notifications/whatsapp-test";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WINDOW_MS = 60_000;
const MAX_REQUESTS = 5;
const buckets = new Map<string, { count: number; resetAt: number }>();

function rateLimit(userId: string): boolean {
  const now = Date.now();
  // This is a per-instance best-effort guard, matching the app's other rate
  // limits. Prune expired entries so unique admin sessions cannot grow it
  // indefinitely.
  if (buckets.size > 500) {
    for (const [key, entry] of buckets) {
      if (entry.resetAt <= now) buckets.delete(key);
    }
  }
  const bucket = buckets.get(userId);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(userId, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  }
  if (bucket.count >= MAX_REQUESTS) return false;
  bucket.count += 1;
  return true;
}

function errorResponse(status: number, code: string, message: string) {
  return NextResponse.json(
    { error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

function sessionView(row: WhatsappTestSessionRow) {
  return {
    id: row.id,
    code: row.code,
    status: row.status,
    senderWaId: row.sender_wa_id,
    senderUserId: row.sender_user_id,
    inboundProviderTimestamp: row.inbound_provider_timestamp,
    receivedAt: row.received_at,
    replyStatus: row.reply_status,
    replyProviderMessageId: row.reply_provider_message_id,
    replyError: row.reply_error_title,
    repliedAt: row.replied_at,
    providerTimestamp: row.provider_timestamp,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

export async function GET() {
  const profile = await getCurrentProfile();
  if (!profile) return errorResponse(401, "UNAUTHENTICATED", "Sign in required.");
  if (profile.role !== "admin") {
    return errorResponse(403, "FORBIDDEN", "Only admins can view WhatsApp tests.");
  }
  try {
    const supabase = await createSupabaseServerClient();
    const expired = await supabase.rpc("expire_whatsapp_test_sessions" as never);
    if (expired.error) throw expired.error;
    const rows = await queryRows<WhatsappTestSessionRow[]>(
      supabase
        .from("whatsapp_test_sessions")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(10)
    );
    return NextResponse.json(
      { sessions: rows.map(sessionView) },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return errorResponse(503, "UNAVAILABLE", "WhatsApp test sessions are unavailable.");
  }
}

/**
 * Admin-created, short-lived code. The caller chooses neither sender nor reply
 * text, and cannot use this route to enable Job Done template delivery.
 */
export async function POST() {
  const profile = await getCurrentProfile();
  if (!profile) return errorResponse(401, "UNAUTHENTICATED", "Sign in required.");
  if (profile.role !== "admin") {
    return errorResponse(403, "FORBIDDEN", "Only admins can create WhatsApp tests.");
  }
  if (!rateLimit(profile.id)) {
    return errorResponse(429, "RATE_LIMITED", "Too many test requests. Please wait a minute.");
  }

  try {
    const supabase = await createSupabaseServerClient();
    const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const created = await supabase.rpc(
        "create_whatsapp_test_session" as never,
        {
          p_code: generateWhatsappTestCode(),
          p_expires_at: expiresAt,
        } as never
      );
      if (!created.error) {
        return NextResponse.json(
          { session: sessionView(created.data as WhatsappTestSessionRow) },
          { status: 201, headers: { "Cache-Control": "no-store" } }
        );
      }
      lastError = created.error;
      const code = (created.error as { code?: string }).code;
      if (code !== "23505") break;
    }
    throw lastError ?? new Error("Could not create WhatsApp test session.");
  } catch (error) {
    const rpcError = error as { message?: string; details?: string; code?: string };
    if (rpcError?.message || rpcError?.details || rpcError?.code) {
      const mapped = mapRpcError(rpcError);
      const status =
        mapped.code === "UNAUTHENTICATED"
          ? 401
          : mapped.code === "FORBIDDEN"
            ? 403
            : mapped.code === "VALIDATION"
              ? 422
              : 503;
      return errorResponse(status, mapped.code, mapped.message);
    }
    return errorResponse(503, "UNAVAILABLE", "Could not create a WhatsApp test.");
  }
}
