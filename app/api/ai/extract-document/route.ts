import { NextResponse, type NextRequest } from "next/server";
import { getCurrentProfile } from "@/lib/auth/session";
import {
  extractDocumentWithModel,
  MAX_DOCUMENT_BYTES,
  validateDocumentInput,
} from "@/lib/ai/multimodal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Single-instance guard, matching the AI query route's documented limitation.
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 10;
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

function errorResponse(status: number, message: string) {
  return NextResponse.json(
    { mode: "error", error: { message } },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * Read-only extraction preview. The route never writes to Supabase, creates
 * order fields, or calls a workflow mutation. Managers review/edit the returned
 * values manually; no extracted field is auto-applied.
 */
export async function POST(request: NextRequest) {
  const profile = await getCurrentProfile();
  if (!profile) return errorResponse(401, "Sign in required.");
  if (profile.role !== "manager") {
    return errorResponse(403, "Document understanding is manager-only.");
  }
  if (!rateLimit(profile.id)) {
    return errorResponse(429, "Too many extraction requests. Please wait a minute.");
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return errorResponse(422, "Upload a PDF, JPEG, PNG, or WebP document up to 4 MB.");
  }

  // Reject unexpected fields rather than silently accepting arbitrary form data.
  for (const key of form.keys()) {
    if (key !== "file") return errorResponse(422, "Unexpected upload field.");
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return errorResponse(422, "Choose a synthetic PDF or image to read.");
  }
  if (file.size <= 0 || file.size > MAX_DOCUMENT_BYTES) {
    return errorResponse(422, "Document must be between 1 byte and 4 MB.");
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const validated = validateDocumentInput({ mimeType: file.type, size: file.size, bytes });
  if (!validated.ok) return errorResponse(422, validated.reason);

  const result = await extractDocumentWithModel({
    bytes,
    mimeType: validated.mimeType,
    name: file.name,
  });

  return NextResponse.json(
    {
      mode: result.mode,
      source: result.source,
      note: result.note,
      fields: result.fields,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}