import { createHash } from "node:crypto";
import { z } from "zod";
import { formatMyr } from "../domain/money";
import { getAiProviderStatus, isModelNarrativeSafe } from "./provider";

export const SUPERVISOR_PROMPT_VERSION = "supervisor-2026-12-12.v2";

export const SUPERVISOR_ASSESSMENT_SYSTEM = [
  "You assess deterministic field-service review signals for a manager.",
  "The supplied signal codes and numeric/evidence fields are the only source of truth.",
  "Do not create new flags, accuse anyone, infer fraud or intent, recommend discipline,",
  "make workflow decisions, or introduce numbers/facts not in the supplied evidence.",
  "Return one JSON object only with exactly this shape:",
  '{"summary":"factual review summary, max 400 chars","signals":[{"code":"PRICE_VARIANCE"|"NO_PHOTO","explanation":"plain words, max 240 chars"}],"reviewChecks":["VERIFY_EXTRA_CHARGES"|"CHECK_IMAGE_EVIDENCE"|"CONFIRM_COMPLETION_DETAILS"]}',
  "Use only codes present in the input. Include every supplied signal exactly once.",
  "reviewChecks must include VERIFY_EXTRA_CHARGES for PRICE_VARIANCE and",
  "CHECK_IMAGE_EVIDENCE for NO_PHOTO. Keep the deterministic flags authoritative.",
].join(" ");

const REVIEW_CHECK_TEXT = {
  VERIFY_EXTRA_CHARGES:
    "Compare the final amount with the quote and review the documented extra-charge reason.",
  CHECK_IMAGE_EVIDENCE:
    "Check the evidence list for image files; video and PDF files do not count as photos.",
  CONFIRM_COMPLETION_DETAILS:
    "Confirm the persisted completion details before approving the review.",
} as const;

type ReviewCheckCode = keyof typeof REVIEW_CHECK_TEXT;

const assessmentSchema = z
  .object({
    summary: z.string().trim().min(1).max(400),
    signals: z
      .array(
        z
          .object({
            code: z.enum(["PRICE_VARIANCE", "NO_PHOTO"]),
            explanation: z.string().trim().min(1).max(240),
          })
          .strict()
      )
      .min(1)
      .max(2),
    reviewChecks: z
      .array(z.enum(["VERIFY_EXTRA_CHARGES", "CHECK_IMAGE_EVIDENCE", "CONFIRM_COMPLETION_DETAILS"]))
      .min(1)
      .max(3),
  })
  .strict();

export interface SupervisorEvidence {
  orderNo: string;
  quotedSen: number;
  finalSen: number;
  extraSen: number;
  imageCount: number;
  evidenceCount: number;
  flags: Array<{ code: string; explanation: string }>;
}

export interface SupervisorReviewCheck {
  code: ReviewCheckCode;
  text: string;
}

export interface SupervisorExplanation {
  mode: "ai" | "system_fallback";
  source: "Amazon Bedrock" | "Deterministic rules";
  summary: string;
  /** Model wording is supplementary only; never replaces the rule text. */
  explanations: Array<{ code: string; text: string }>;
  reviewChecks: SupervisorReviewCheck[];
  modelId?: string | null;
}

const unsafeNarrativePattern =
  /\b(fraud\w*|dishonest\w*|stole|steal\w*|thief|deliberate(?:ly)?|intentional(?:ly)?|overcharg(?:e|ed|ing)|disciplinary|terminate|dismiss(?:ed)?|reject(?:ed|ion)?|accus\w*|blam\w*|culpab\w*|guilty|without permission|unauthori[sz]ed|innocent|not suspicious)\b/i;

const contradictionPattern =
  /\b(no price variance|not a price variance|no (?:issue|problem|concern|discrepancy)|not an? (?:issue|problem|concern|discrepancy)|nothing wrong|within (?:the )?(?:allowed|normal|expected|acceptable)|does not exceed|did not exceed|not exceed|no missing|not missing|fully justified|no need (?:for|to)|should be (?:approved|closed|rejected)|(?:approve|close|reject) (?:this|the) (?:job|order|review))\b/i;

function hasContradiction(code: string, text: string): boolean {
  if (unsafeNarrativePattern.test(text) || contradictionPattern.test(text)) return true;
  if (
    code === "NO_PHOTO" &&
    /(?<!no )\b(?:photo|image)s?\b[^.]{0,30}\b(?:present|attached|included)\b|\bhas (?:a |an )?(?:photo|image)\b|\b(?:photo|image)s?\b[^.]{0,20}\b(?:exists?|is available)\b/i.test(
      text
    )
  ) {
    return true;
  }
  return false;
}

function requiredReviewCheckCodes(evidence: SupervisorEvidence): ReviewCheckCode[] {
  const codes: ReviewCheckCode[] = [];
  if (evidence.flags.some((flag) => flag.code === "PRICE_VARIANCE")) {
    codes.push("VERIFY_EXTRA_CHARGES");
  }
  if (evidence.flags.some((flag) => flag.code === "NO_PHOTO")) {
    codes.push("CHECK_IMAGE_EVIDENCE");
  }
  codes.push("CONFIRM_COMPLETION_DETAILS");
  return codes;
}

function canonicalEvidence(evidence: SupervisorEvidence) {
  return {
    orderNo: evidence.orderNo,
    quotedSen: evidence.quotedSen,
    finalSen: evidence.finalSen,
    extraSen: evidence.extraSen,
    quotedMyr: formatMyr(evidence.quotedSen),
    finalMyr: formatMyr(evidence.finalSen),
    extraMyr: formatMyr(evidence.extraSen),
    imageCount: evidence.imageCount,
    evidenceCount: evidence.evidenceCount,
    flags: [...evidence.flags]
      .map((flag) => ({ code: flag.code, explanation: flag.explanation }))
      .sort((a, b) => a.code.localeCompare(b.code)),
  };
}

/** Stable evidence key; changing amounts/evidence/flags invalidates old output. */
export function buildSupervisorEvidenceHash(evidence: SupervisorEvidence): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalEvidence(evidence)), "utf8")
    .digest("hex");
}

/**
 * The no-photo alert in plain words. Only evidence of the work counts: a payment receipt is not
 * evidence, and videos and PDFs are evidence but do not count as photos.
 */
function noPhotoText(evidenceCount: number): string {
  if (evidenceCount === 0) return "No photos or other evidence of the work were attached.";
  return evidenceCount === 1
    ? "No photos of the work were attached. The 1 evidence file is a video or PDF, which does not count as a photo."
    : `No photos of the work were attached. The ${evidenceCount} evidence files are videos or PDFs, which do not count as photos.`;
}

/** Deterministic authoritative display text; model prose is optional. */
export function deterministicSupervisorExplanation(
  evidence: SupervisorEvidence
): SupervisorExplanation {
  const explanations = [...evidence.flags]
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((flag) => ({
      code: flag.code,
      text:
        flag.code === "PRICE_VARIANCE"
          ? `The final amount is ${formatMyr(evidence.finalSen)} against a quoted price of ${formatMyr(
              evidence.quotedSen
            )}, with ${formatMyr(evidence.extraSen)} in extra charges. Check the reason the technician gave; this alone is not proof of a problem.`
          : flag.code === "NO_PHOTO" && evidence.imageCount === 0
            ? noPhotoText(evidence.evidenceCount)
            : flag.explanation,
    }));
  const reviewChecks = requiredReviewCheckCodes(evidence).map((code) => ({
    code,
    text: REVIEW_CHECK_TEXT[code],
  }));
  return {
    mode: "system_fallback",
    source: "Deterministic rules",
    summary:
      evidence.flags.length === 0
        ? "Neither rule raised an alert for this job."
        : `${evidence.flags.length === 1 ? "1 alert was" : `${evidence.flags.length} alerts were`} raised for this job. An alert is a prompt to check, not proof of a problem.`,
    explanations,
    reviewChecks,
    modelId: null,
  };
}

function extractJsonObject(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Validate model output against the supplied flag set. The model cannot add a
 * signal, remove one, introduce a new number, negate a signal, or recommend a
 * workflow/personnel action.
 */
export function validateSupervisorExplanation(
  value: unknown,
  evidence: SupervisorEvidence
): SupervisorExplanation | null {
  const parsed = assessmentSchema.safeParse(value);
  if (!parsed.success) return null;

  const expected = new Set(evidence.flags.map((flag) => flag.code));
  if (parsed.data.signals.length !== expected.size) return null;
  if (parsed.data.signals.some((signal) => !expected.has(signal.code))) return null;
  if (new Set(parsed.data.signals.map((signal) => signal.code)).size !== expected.size) {
    return null;
  }

  const canonical = canonicalEvidence(evidence);
  if (!isModelNarrativeSafe(parsed.data.summary, canonical)) return null;
  if (hasContradiction("", parsed.data.summary)) return null;

  const explanations = parsed.data.signals.map((signal) => {
    if (!isModelNarrativeSafe(signal.explanation, canonical)) return null;
    if (hasContradiction(signal.code, signal.explanation)) return null;
    return { code: signal.code, text: signal.explanation };
  });
  if (explanations.some((item) => item === null)) return null;

  const suppliedChecks = new Set(parsed.data.reviewChecks);
  if (suppliedChecks.size !== parsed.data.reviewChecks.length) return null;
  const requiredChecks = requiredReviewCheckCodes(evidence);
  if (requiredChecks.some((code) => !suppliedChecks.has(code))) return null;
  const reviewChecks = [...suppliedChecks].map((code) => ({
    code,
    text: REVIEW_CHECK_TEXT[code],
  }));

  return {
    mode: "ai",
    source: "Amazon Bedrock",
    summary: parsed.data.summary,
    explanations: explanations as Array<{ code: string; text: string }>,
    reviewChecks,
    modelId: process.env.BEDROCK_MODEL_ID?.trim() || null,
  };
}

export async function explainSupervisorSignals(
  evidence: SupervisorEvidence
): Promise<SupervisorExplanation> {
  const fallback = deterministicSupervisorExplanation(evidence);
  if (evidence.flags.length === 0 || !getAiProviderStatus().configured) return fallback;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const { ConverseCommand } = await import("@aws-sdk/client-bedrock-runtime");
    const { createBedrockClient } = await import("./aws-client");
    const modelId = process.env.BEDROCK_MODEL_ID!.trim();
    const response = await createBedrockClient({ maxAttempts: 2 }).send(
      new ConverseCommand({
        modelId,
        system: [{ text: SUPERVISOR_ASSESSMENT_SYSTEM }],
        messages: [
          {
            role: "user",
            content: [{ text: JSON.stringify(canonicalEvidence(evidence)) }],
          },
        ],
        inferenceConfig: { maxTokens: 650 },
      }),
      { abortSignal: controller.signal }
    );
    const text = response.output?.message?.content
      ?.map((block) => ("text" in block ? (block.text ?? "") : ""))
      .join("")
      .trim();
    return (text ? validateSupervisorExplanation(extractJsonObject(text), evidence) : null) ?? fallback;
  } catch {
    return fallback;
  } finally {
    clearTimeout(timeout);
  }
}