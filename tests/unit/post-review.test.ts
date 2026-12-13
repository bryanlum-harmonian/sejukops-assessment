import { describe, expect, it } from "vitest";
import { isValidCustomerPhone } from "@/lib/validation/phone";
import { createOrderSchema, technicianContactSchema } from "@/lib/validation/schemas";
import {
  renderAssignmentMessage,
  renderCustomerJobDoneMessage,
} from "@/lib/notifications/whatsapp";
import {
  buildSupervisorEvidenceHash,
  deterministicSupervisorExplanation,
  validateSupervisorExplanation,
  type SupervisorEvidence,
} from "@/lib/ai/supervisor";

describe("post-review repairs (order input, notifications, supervisor AI)", () => {
  it("rejects punctuation-only and malformed phone input while accepting formatted numbers", () => {
    for (const value of ["-------", "(((((((", "1234567", "+601234567890123456", "abc60123456789"]) {
      expect(isValidCustomerPhone(value)).toBe(false);
    }
    for (const value of ["+6012-345 6789", "0123456789", "+14155552671", "+60 12-345 6789"]) {
      expect(isValidCustomerPhone(value)).toBe(true);
    }
    const base = {
      customerName: "Ahmad",
      serviceAddress: "No. 12 Jalan Sejuk",
      problemDescription: "Aircond cleaning",
      serviceTypeId: "11111111-1111-4111-8111-111111111111",
      quotedPrice: "120",
    };
    expect(createOrderSchema.safeParse({ ...base, customerPhone: "-------" }).success).toBe(false);
    expect(createOrderSchema.safeParse({ ...base, customerPhone: "+6012-345 6789" }).success).toBe(
      true
    );
    expect(
      technicianContactSchema.safeParse({
        technicianId: "11111111-1111-4111-8111-111111111111",
        contactPhone: "-------",
      }).success
    ).toBe(false);
    expect(
      technicianContactSchema.safeParse({
        technicianId: "11111111-1111-4111-8111-111111111111",
        contactPhone: "",
      }).success
    ).toBe(true);
  });

  it("renders an assignment draft from persisted order and schedule values", () => {
    const message = renderAssignmentMessage({
      technicianName: "Ali",
      orderNo: "ORDER10000",
      customerName: "Demo Ahmad",
      serviceAddress: "No. 12 Jalan Sejuk",
      scheduledAtIso: "2026-12-12T03:32:00.000Z",
    });
    expect(message).toContain("Hi Ali,");
    expect(message).toContain("ORDER10000");
    expect(message).toContain("Demo Ahmad");
    expect(message).toContain("12 Dec 2026");
    expect(message).not.toMatch(/sent|delivered/i);
    expect(
      renderAssignmentMessage({
        technicianName: "Ali",
        orderNo: "ORDER10000",
        customerName: "Demo Ahmad",
        serviceAddress: "No. 12 Jalan Sejuk",
        scheduledAtIso: null,
      })
    ).toContain("not set");
  });

  it("keeps the customer message in draft language", () => {
    const message = renderCustomerJobDoneMessage({
      customerName: "Ahmad",
      orderNo: "ORDER1234",
      technicianName: "Ali",
      completedAtIso: "2026-12-11T03:32:00.000Z",
    });
    expect(message).toContain("ORDER1234");
    expect(message).not.toMatch(/sent|delivered/i);
  });

  const evidence: SupervisorEvidence = {
    orderNo: "ORDER1234",
    quotedSen: 10_000,
    finalSen: 20_000,
    extraSen: 10_000,
    imageCount: 0,
    evidenceCount: 1,
    flags: [
      { code: "PRICE_VARIANCE", explanation: "Rule flag" },
      { code: "NO_PHOTO", explanation: "Rule flag" },
    ],
  };

  it("provides deterministic supervisor explanations without model dependency", () => {
    const result = deterministicSupervisorExplanation(evidence);
    expect(result.explanations.map((item) => item.code)).toEqual(["NO_PHOTO", "PRICE_VARIANCE"]);
    expect(result.explanations[1].text.replace(/\u00a0/g, " ")).toContain("RM 200.00");
    expect(result.explanations[1].text.replace(/\u00a0/g, " ")).toContain("RM 100.00");
    expect(result.explanations[0].text).toBe(
      "No photos of the work were attached. The 1 evidence file is a video or PDF, which does not count as a photo."
    );
    expect(result.summary).toBe(
      "2 alerts were raised for this job. An alert is a prompt to check, not proof of a problem."
    );
  });

  it("words the fallback summary for one alert, no files and no alerts", () => {
    const noFiles = deterministicSupervisorExplanation({
      ...evidence,
      evidenceCount: 0,
      flags: [{ code: "NO_PHOTO", explanation: "Rule flag" }],
    });
    expect(noFiles.explanations[0].text).toBe("No photos or other evidence of the work were attached.");
    expect(noFiles.summary).toMatch(/^1 alert was raised for this job\./);
    const twoVideos = deterministicSupervisorExplanation({
      ...evidence,
      evidenceCount: 2,
      flags: [{ code: "NO_PHOTO", explanation: "Rule flag" }],
    });
    expect(twoVideos.explanations[0].text).toBe(
      "No photos of the work were attached. The 2 evidence files are videos or PDFs, which do not count as photos."
    );
    expect(deterministicSupervisorExplanation({ ...evidence, flags: [] }).summary).toBe(
      "Neither rule raised an alert for this job."
    );
  });

  it("hashes evidence deterministically and invalidates changed flags", () => {
    expect(buildSupervisorEvidenceHash(evidence)).toBe(buildSupervisorEvidenceHash({ ...evidence }));
    expect(buildSupervisorEvidenceHash(evidence)).not.toBe(
      buildSupervisorEvidenceHash({ ...evidence, finalSen: evidence.finalSen + 1 })
    );
    expect(buildSupervisorEvidenceHash(evidence)).not.toBe(
      buildSupervisorEvidenceHash({ ...evidence, flags: [evidence.flags[0]] })
    );
  });

  it("rejects invented supervisor signals, numbers, and accusations", () => {
    expect(
      validateSupervisorExplanation(
        {
          summary: "The final is RM 200.00 versus quote RM 100.00; no image evidence was attached.",
          signals: [
            { code: "PRICE_VARIANCE", explanation: "Final is RM 200.00 versus quote RM 100.00." },
            { code: "NO_PHOTO", explanation: "No image evidence was attached." },
          ],
          reviewChecks: [
            "VERIFY_EXTRA_CHARGES",
            "CHECK_IMAGE_EVIDENCE",
            "CONFIRM_COMPLETION_DETAILS",
          ],
        },
        evidence
      )
    ).not.toBeNull();
    for (const unsafe of [
      "The technician committed fraud.",
      "The technician deliberately overcharged the customer.",
      "There is no price variance.",
      "There is no issue with this job.",
    ]) {
      expect(
        validateSupervisorExplanation(
          {
            summary: "Review the persisted signals.",
            signals: [
              { code: "PRICE_VARIANCE", explanation: unsafe },
              { code: "NO_PHOTO", explanation: "No image evidence was attached." },
            ],
            reviewChecks: [
              "VERIFY_EXTRA_CHARGES",
              "CHECK_IMAGE_EVIDENCE",
              "CONFIRM_COMPLETION_DETAILS",
            ],
          },
          evidence
        )
      ).toBeNull();
    }
    expect(
      validateSupervisorExplanation(
        {
          summary: "Review the persisted signals.",
          signals: [
            { code: "PRICE_VARIANCE", explanation: "Final was RM 999.00." },
            { code: "NO_PHOTO", explanation: "No image evidence was attached." },
          ],
          reviewChecks: [
            "VERIFY_EXTRA_CHARGES",
            "CHECK_IMAGE_EVIDENCE",
            "CONFIRM_COMPLETION_DETAILS",
          ],
        },
        evidence
      )
    ).toBeNull();
    expect(
      validateSupervisorExplanation(
        {
          summary: "Only one signal.",
          signals: [{ code: "PRICE_VARIANCE", explanation: "Only one signal." }],
          reviewChecks: [
            "VERIFY_EXTRA_CHARGES",
            "CHECK_IMAGE_EVIDENCE",
            "CONFIRM_COMPLETION_DETAILS",
          ],
        },
        evidence
      )
    ).toBeNull();
  });
});