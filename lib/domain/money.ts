import { DomainError } from "./types";

/**
 * Money helpers. All persisted amounts are integer sen.
 *
 * Parsing is string-based on purpose: Number("120.00") * 100 can drift for
 * values like 30.50. We validate the decimal shape, then split whole and
 * fractional parts so the conversion is exact.
 */

const MAX_SEN = 1_000_000_000; // RM 10,000,000.00 — sane assessment bound.

export function parseMyrToSen(input: string): number {
  const trimmed = input.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
    throw new DomainError(
      "VALIDATION",
      "Amount must be a non-negative number with at most 2 decimal places (e.g. 120 or 120.50)."
    );
  }
  const [whole, fraction = ""] = trimmed.split(".");
  const sen = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(sen) || sen < 0 || sen > MAX_SEN) {
    throw new DomainError("VALIDATION", "Amount is outside the supported range.");
  }
  return sen;
}

export function formatMyr(sen: number): string {
  return new Intl.NumberFormat("en-MY", {
    style: "currency",
    currency: "MYR",
  }).format(sen / 100);
}

export function assertSen(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_SEN) {
    throw new DomainError("VALIDATION", `${field} must be a non-negative integer number of sen.`);
  }
  return value;
}

/**
 * Final amount is ALWAYS calculated on the server from the authoritative
 * stored quote plus extra charges. A client-submitted total is ignored.
 */
export function calculateFinalAmountSen(quotedPriceSen: number, extraChargesSen: number): number {
  assertSen(quotedPriceSen, "quotedPriceSen");
  assertSen(extraChargesSen, "extraChargesSen");
  const total = quotedPriceSen + extraChargesSen;
  if (!Number.isSafeInteger(total) || total > MAX_SEN) {
    throw new DomainError("VALIDATION", "Final amount is outside the supported range.");
  }
  return total;
}

export const MAX_ALLOWED_SEN = MAX_SEN;