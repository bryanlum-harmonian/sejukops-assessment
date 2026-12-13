import { describe, expect, it } from "vitest";
import {
  aiQuerySchema,
  completeOrderSchema,
  createOrderSchema,
} from "@/lib/validation/schemas";
import {
  MAX_EVIDENCE_FILES,
  remainingEvidenceSlots,
  validateEvidenceFile,
} from "@/lib/storage/validation";

describe("evidence slot accounting (T07)", () => {
  it("offers all six slots on a job with no evidence", () => {
    expect(MAX_EVIDENCE_FILES).toBe(6);
    expect(remainingEvidenceSlots(0, 0)).toBe(6);
  });

  it("does not count a finished upload twice", () => {
    // A finished upload is registered, so it is already part of the attached count and is no
    // longer in flight. Three single-photo picks must therefore leave three slots, not zero.
    expect(remainingEvidenceSlots(3, 0)).toBe(3);
    expect(remainingEvidenceSlots(5, 0)).toBe(1);
  });

  it("counts uploads still in flight against the cap", () => {
    expect(remainingEvidenceSlots(3, 2)).toBe(1);
    expect(remainingEvidenceSlots(0, 6)).toBe(0);
  });

  it("never goes below zero", () => {
    expect(remainingEvidenceSlots(6, 0)).toBe(0);
    expect(remainingEvidenceSlots(5, 4)).toBe(0);
  });
});

describe("input validation (T02/T06/T07)", () => {
  const validOrder = {
    customerName: "Ahmad",
    customerPhone: "+60123456789",
    serviceAddress: "No. 12 Jalan Sejuk, Shah Alam",
    problemDescription: "Aircond cleaning",
    serviceTypeId: "11111111-1111-4111-8111-111111111111",
    quotedPrice: "120.00",
  };

  it("accepts a valid order and optional assignment/notes", () => {
    expect(createOrderSchema.safeParse(validOrder).success).toBe(true);
  });

  it("rejects missing required fields, invalid money and invalid UUIDs", () => {
    expect(createOrderSchema.safeParse({ ...validOrder, customerName: "" }).success).toBe(false);
    expect(createOrderSchema.safeParse({ ...validOrder, quotedPrice: "12.345" }).success).toBe(false);
    expect(createOrderSchema.safeParse({ ...validOrder, quotedPrice: "-5" }).success).toBe(false);
    expect(createOrderSchema.safeParse({ ...validOrder, serviceTypeId: "not-a-uuid" }).success).toBe(false);
  });

  it("requires work done and valid extra charges on completion", () => {
    expect(
      completeOrderSchema.safeParse({
        orderId: "11111111-1111-4111-8111-111111111111",
        expectedVersion: 1,
        workDone: "",
        extraCharges: "0",
      }).success
    ).toBe(false);
    expect(
      completeOrderSchema.safeParse({
        orderId: "11111111-1111-4111-8111-111111111111",
        expectedVersion: 1,
        workDone: "Done",
        extraCharges: "30.50",
      }).success
    ).toBe(true);
  });

  it("validates optional payment recording rules", () => {
    const completion = {
      orderId: "11111111-1111-4111-8111-111111111111",
      expectedVersion: 1,
      workDone: "Done",
      extraCharges: "30.50",
    };
    expect(
      completeOrderSchema.safeParse({
        ...completion,
        paymentAmount: "150.50",
        paymentMethod: "cash",
      }).success
    ).toBe(true);
    expect(
      completeOrderSchema.safeParse({ ...completion, paymentAmount: "0.00", paymentMethod: "cash" })
        .success
    ).toBe(false);
    expect(
      completeOrderSchema.safeParse({ ...completion, paymentAmount: "150.50" }).success
    ).toBe(false);
    expect(
      completeOrderSchema.safeParse({ ...completion, paymentMethod: "cash" }).success
    ).toBe(false);
  });

  it("rejects AI oversized input and unsupported context", () => {
    expect(aiQuerySchema.safeParse({ question: "x".repeat(501) }).success).toBe(false);
    expect(
      aiQuerySchema.safeParse({ question: "hi", context: { period: "next_year" } }).success
    ).toBe(false);
  });

  it("enforces evidence type and size limits", () => {
    expect(validateEvidenceFile({ type: "text/html", size: 10, name: "x.html" })).toMatch(/only/i);
    expect(validateEvidenceFile({ type: "image/png", size: 6 * 1024 * 1024, name: "x.png" })).toMatch(/MB/);
    expect(validateEvidenceFile({ type: "application/pdf", size: 1024, name: "x.pdf" })).toBeNull();
  });
});
