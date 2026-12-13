import { describe, expect, it } from "vitest";
import {
  calculateFinalAmountSen,
  formatMyr,
  parseMyrToSen,
} from "@/lib/domain/money";
import { DomainError } from "@/lib/domain/types";

function expectValidationError(fn: () => unknown) {
  try {
    fn();
    throw new Error("Expected validation error");
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe("VALIDATION");
  }
}

describe("money (T06)", () => {
  it("parses decimal strings exactly without float drift", () => {
    expect(parseMyrToSen("120.00")).toBe(12000);
    expect(parseMyrToSen("120.5")).toBe(12050);
    expect(parseMyrToSen("30.50")).toBe(3050);
    expect(parseMyrToSen("0")).toBe(0);
    expect(parseMyrToSen(" 99.99 ")).toBe(9999);
  });

  it("adds quote 120.00 + extras 30.50 = 150.50", () => {
    const quote = parseMyrToSen("120.00");
    const extra = parseMyrToSen("30.50");
    expect(calculateFinalAmountSen(quote, extra)).toBe(15050);
    expect(formatMyr(15050)).toContain("150.50");
  });

  it("rejects negative, over-precision, non-numeric and unsafe values", () => {
    for (const bad of ["-1", "1.234", "abc", "1,000", "", "0.001", "99999999.99"]) {
      expectValidationError(() => parseMyrToSen(bad));
    }
  });

  it("rejects negative or fractional sen at the integer boundary", () => {
    expectValidationError(() => calculateFinalAmountSen(-1, 0));
    expectValidationError(() => calculateFinalAmountSen(100, 1.5));
  });

  it("enforces the database money bound on quote plus extras", () => {
    expectValidationError(() => calculateFinalAmountSen(1_000_000_000, 1));
    expectValidationError(() => calculateFinalAmountSen(999_999_999, 2));
    expect(calculateFinalAmountSen(999_999_999, 1)).toBe(1_000_000_000);
    expect(calculateFinalAmountSen(999_999_999, 0)).toBe(999_999_999);
  });
});
