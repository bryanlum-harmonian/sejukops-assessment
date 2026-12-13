import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../supabase/database.types";
import type {
  FlagRow,
  OrderRow,
  CompletionRow,
  AttachmentRow,
  SupervisorAssessmentRow,
} from "../supabase/database.types";
import {
  buildSupervisorEvidenceHash,
  deterministicSupervisorExplanation,
  SUPERVISOR_PROMPT_VERSION,
  type SupervisorEvidence,
  type SupervisorReviewCheck,
} from "./supervisor";

export interface SupervisorAssessmentView {
  id: string;
  mode: "ai" | "system_fallback";
  source: "Amazon Bedrock" | "Deterministic rules";
  summary: string;
  explanations: Array<{ code: string; text: string }>;
  reviewChecks: SupervisorReviewCheck[];
  modelId: string | null;
  createdAt: string;
  current: boolean;
}

export function buildSupervisorEvidence(params: {
  order: OrderRow;
  completion: CompletionRow;
  flags: FlagRow[];
  attachments: AttachmentRow[];
}): SupervisorEvidence {
  const evidence = params.attachments.filter((attachment) => attachment.purpose === "evidence");
  return {
    orderNo: params.order.order_no,
    quotedSen: params.order.quoted_price_sen,
    finalSen: params.completion.final_amount_sen,
    extraSen: params.completion.extra_charges_sen,
    imageCount: evidence.filter((attachment) => attachment.mime_type.startsWith("image/")).length,
    evidenceCount: evidence.length,
    flags: [...params.flags]
      .sort((a, b) => a.rule_code.localeCompare(b.rule_code))
      .map((flag) => ({ code: flag.rule_code, explanation: flag.explanation })),
  };
}

const REVIEW_CHECK_TEXT = {
  VERIFY_EXTRA_CHARGES:
    "Compare the final amount with the quote and review the documented extra-charge reason.",
  CHECK_IMAGE_EVIDENCE:
    "Check the evidence list for image files; video and PDF files do not count as photos.",
  CONFIRM_COMPLETION_DETAILS:
    "Confirm the persisted completion details before approving the review.",
} as const;

function isReviewCheck(value: unknown): value is SupervisorReviewCheck {
  if (!value || typeof value !== "object") return false;
  const item = value as { code?: unknown; text?: unknown };
  return (
    typeof item.code === "string" &&
    Object.hasOwn(REVIEW_CHECK_TEXT, item.code) &&
    item.text === REVIEW_CHECK_TEXT[item.code as keyof typeof REVIEW_CHECK_TEXT]
  );
}

function toView(
  row: SupervisorAssessmentRow,
  currentEvidenceHash: string | null
): SupervisorAssessmentView {
  const explanations = Array.isArray(row.explanations)
    ? row.explanations.filter(
        (item): item is { code: string; text: string } =>
          Boolean(item) &&
          typeof item === "object" &&
          ["PRICE_VARIANCE", "NO_PHOTO"].includes(
            String((item as { code?: unknown }).code)
          ) &&
          typeof (item as { text?: unknown }).text === "string" &&
          ((item as { text: string }).text.length > 0) &&
          (item as { text: string }).text.length <= 240
      )
    : [];
  const reviewChecks = Array.isArray(row.review_checks)
    ? row.review_checks.filter(isReviewCheck)
    : [];
  return {
    id: row.id,
    mode: row.mode,
    source: row.source,
    summary: row.summary,
    explanations,
    reviewChecks,
    modelId: row.model_id,
    createdAt: row.created_at,
    current: currentEvidenceHash !== null && row.evidence_hash === currentEvidenceHash,
  };
}

/** Read persisted assessments only. Page rendering never invokes Bedrock. */
type ScopedSupabase = Pick<SupabaseClient<Database>, "from">;

export async function getLatestSupervisorAssessment(
  supabase: ScopedSupabase,
  orderId: string,
  currentEvidence: SupervisorEvidence | null
): Promise<SupervisorAssessmentView | null> {
  const { data, error } = await supabase
    .from("supervisor_assessments")
    .select("*")
    .eq("order_id", orderId)
    .eq("prompt_version", SUPERVISOR_PROMPT_VERSION)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return toView(
    data as SupervisorAssessmentRow,
    currentEvidence ? buildSupervisorEvidenceHash(currentEvidence) : null
  );
}

/** Present a persisted row with the same bounded field validation as reads. */
export function presentSupervisorAssessment(
  row: SupervisorAssessmentRow,
  current: boolean
): SupervisorAssessmentView {
  return toView(row, current ? row.evidence_hash : null);
}

export function fallbackAssessmentView(
  evidence: SupervisorEvidence
): SupervisorAssessmentView {
  const fallback = deterministicSupervisorExplanation(evidence);
  return {
    id: "deterministic-current",
    mode: fallback.mode,
    source: fallback.source,
    summary: fallback.summary,
    explanations: fallback.explanations,
    reviewChecks: fallback.reviewChecks,
    modelId: null,
    createdAt: new Date(0).toISOString(),
    current: true,
  };
}