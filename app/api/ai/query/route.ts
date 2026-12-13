import { NextResponse, type NextRequest } from "next/server";
import { aiQuerySchema } from "@/lib/validation/schemas";
import { runControlledQuery } from "@/lib/ai/query-service";
import { getCurrentProfile } from "@/lib/auth/session";
import { DomainError } from "@/lib/domain/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// In-memory per-user rate limit. Single-instance only; documented limitation.
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 20;
const buckets = new Map<string, { count: number; resetAt: number }>();

function rateLimit(userId: string): boolean {
  const now = Date.now();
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
  return NextResponse.json({ mode: "error", error: { code, message } }, { status });
}

export async function POST(request: NextRequest) {
  const profile = await getCurrentProfile();
  if (!profile) {
    return errorResponse(401, "UNAUTHENTICATED", "Sign in required.");
  }
  if (profile.role !== "manager") {
    return errorResponse(403, "FORBIDDEN", "The operations assistant is manager-only.");
  }
  if (!rateLimit(profile.id)) {
    return errorResponse(429, "RATE_LIMITED", "Too many questions. Please wait a minute.");
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse(422, "VALIDATION", "Request body must be valid JSON.");
  }

  const parsed = aiQuerySchema.safeParse(body);
  if (!parsed.success) {
    return errorResponse(
      422,
      "VALIDATION",
      parsed.error.issues[0]?.message ?? "Invalid question."
    );
  }

  try {
    const result = await runControlledQuery({
      question: parsed.data.question,
      context: parsed.data.context,
    });
    return NextResponse.json(result, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof DomainError) {
      const status =
        error.code === "UNAUTHENTICATED"
          ? 401
          : error.code === "FORBIDDEN"
            ? 403
            : error.code === "NOT_FOUND"
              ? 404
              : error.code === "VALIDATION" || error.code === "CONFLICT"
                ? 422
                : 503;
      return errorResponse(status, error.code, error.message);
    }
    return errorResponse(503, "UNAVAILABLE", "System records are unavailable right now.");
  }
}