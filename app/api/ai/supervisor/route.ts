import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getCurrentProfile } from "@/lib/auth/session";
import { DomainError } from "@/lib/domain/types";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseServiceClient } from "@/lib/supabase/service";
import type { SupervisorAssessmentRow } from "@/lib/supabase/database.types";
import {
  buildSupervisorEvidenceHash,
  deterministicSupervisorExplanation,
  explainSupervisorSignals,
  SUPERVISOR_PROMPT_VERSION,
} from "@/lib/ai/supervisor";
import {
  getLatestSupervisorAssessment,
  presentSupervisorAssessment,
  type SupervisorAssessmentView,
} from "@/lib/ai/supervisor-data";
import { loadSupervisorEvidenceContext } from "@/lib/ai/supervisor-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ orderId: z.string().uuid() }).strict();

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

function errorResponse(status: number, code: string, message: string) {
  return NextResponse.json(
    { mode: "error", error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

function viewFromRow(
  row: SupervisorAssessmentRow,
  current: boolean
): SupervisorAssessmentView {
  return presentSupervisorAssessment(row, current);
}

/**
 * Read persisted assessments only; never trigger Bedrock from page render or
 * GET. Evidence is rebuilt through the manager's RLS-scoped client so `current`
 * reflects the canonical order/completion/flag/attachment state.
 */
export async function GET(request: NextRequest) {
  const profile = await getCurrentProfile();
  if (!profile) return errorResponse(401, "UNAUTHENTICATED", "Sign in required.");
  if (profile.role !== "manager") {
    return errorResponse(403, "FORBIDDEN", "Supervisor assessment is manager-only.");
  }
  const orderId = request.nextUrl.searchParams.get("orderId");
  if (!orderId || !z.string().uuid().safeParse(orderId).success) {
    return errorResponse(422, "VALIDATION", "A valid order ID is required.");
  }

  try {
    const supabase = await createSupabaseServerClient();
    const context = await loadSupervisorEvidenceContext(supabase, orderId);
    if (!context) {
      return errorResponse(422, "VALIDATION", "A completion is required before assessment.");
    }
    const assessment = await getLatestSupervisorAssessment(
      supabase,
      context.order.id,
      context.evidence
    );
    return NextResponse.json(
      { assessment },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    if (error instanceof DomainError) {
      const status = error.code === "NOT_FOUND" ? 404 : error.code === "FORBIDDEN" ? 403 : 422;
      return errorResponse(status, error.code, error.message);
    }
    return errorResponse(503, "UNAVAILABLE", "Supervisor assessment is unavailable right now.");
  }
}

/**
 * Explicit manager action. The browser client first proves scope and supplies
 * canonical evidence. Model output is generated and validated in Node, then
 * persisted through a service-role-only RPC that has no authenticated grant.
 */
export async function POST(request: NextRequest) {
  const profile = await getCurrentProfile();
  if (!profile) return errorResponse(401, "UNAUTHENTICATED", "Sign in required.");
  if (profile.role !== "manager") {
    return errorResponse(403, "FORBIDDEN", "Supervisor assessment is manager-only.");
  }
  if (!rateLimit(profile.id)) {
    return errorResponse(429, "RATE_LIMITED", "Too many assessments. Please wait a minute.");
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse(422, "VALIDATION", "Request body must be valid JSON.");
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return errorResponse(422, "VALIDATION", "A valid order ID is required.");

  try {
    const supabase = await createSupabaseServerClient();
    const context = await loadSupervisorEvidenceContext(supabase, parsed.data.orderId);
    if (!context) {
      return errorResponse(422, "VALIDATION", "A completion is required before assessment.");
    }
    const evidence = context.evidence;
    const evidenceHash = buildSupervisorEvidenceHash(evidence);

    const { data: existing, error: existingError } = await supabase
      .from("supervisor_assessments")
      .select("*")
      .eq("order_id", context.order.id)
      .eq("evidence_hash", evidenceHash)
      .eq("prompt_version", SUPERVISOR_PROMPT_VERSION)
      .maybeSingle();
    if (existingError) throw existingError;
    if (existing) {
      return NextResponse.json(
        {
          assessment: viewFromRow(existing as SupervisorAssessmentRow, true),
          reused: true,
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    const generated =
      evidence.flags.length === 0
        ? deterministicSupervisorExplanation(evidence)
        : await explainSupervisorSignals(evidence);

    const service = createSupabaseServiceClient();
    const { data: saved, error: saveError } = await service.rpc(
      "save_supervisor_assessment_service" as never,
      {
        p_order_id: context.order.id,
        p_evidence_hash: evidenceHash,
        p_prompt_version: SUPERVISOR_PROMPT_VERSION,
        p_mode: generated.mode,
        p_source: generated.source,
        p_model_id: generated.modelId ?? null,
        p_summary: generated.summary,
        p_explanations: generated.explanations,
        p_review_checks: generated.reviewChecks,
        p_requested_by: profile.id,
      } as never
    );
    if (saveError) throw saveError;
    const row = saved as SupervisorAssessmentRow;
    return NextResponse.json(
      { assessment: viewFromRow(row, true), reused: false },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    if (error instanceof DomainError) {
      const status =
        error.code === "UNAUTHENTICATED"
          ? 401
          : error.code === "FORBIDDEN"
            ? 403
            : error.code === "NOT_FOUND"
              ? 404
              : 422;
      return errorResponse(status, error.code, error.message);
    }
    return errorResponse(503, "UNAVAILABLE", "Supervisor assessment is unavailable right now.");
  }
}