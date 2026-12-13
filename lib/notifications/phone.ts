import { DomainError } from "../domain/types";

/**
 * Conservative E.164-ish normalization.
 *
 * - Accepts explicit international form: +<country><number> (8–15 digits).
 * - Malaysian local form only when unambiguous: 01x -> 60 + digits after 0.
 * - Anything ambiguous is rejected; we never guess a destination country.
 */

export type PhoneNormalization =
  | { ok: true; e164Digits: string }
  | { ok: false; reason: string };

/** Every seeded demo phone number starts with these digits (country code first). */
export const SYNTHETIC_DEMO_PHONE_PREFIX = "601200000";

/**
 * True for a number in the reserved synthetic block, whichever way it is written
 * ("+60120000012", "0120000012", "012-000 0012"). It checks the normalized digits so a local-format
 * spelling cannot slip past a check that only looked at the raw text.
 */
export function isSyntheticDemoPhone(rawPhone: string): boolean {
  const normalized = normalizeWhatsappRecipient(rawPhone);
  const digits = normalized.ok ? normalized.e164Digits : rawPhone.replace(/\D/g, "");
  return digits.startsWith(SYNTHETIC_DEMO_PHONE_PREFIX);
}

export function normalizeWhatsappRecipient(rawPhone: string): PhoneNormalization {
  const trimmed = rawPhone.trim();
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");

  if (digits.length < 8 || digits.length > 15) {
    return { ok: false, reason: "Phone number must contain 8–15 digits." };
  }

  if (hasPlus) {
    return { ok: true, e164Digits: digits };
  }

  // Malaysian mobile: 01x-xxxxxxx / 01xxxxxxxx -> 601xxxxxxxxx
  if (/^01\d{8,9}$/.test(digits)) {
    return { ok: true, e164Digits: `60${digits.slice(1)}` };
  }

  if (digits.startsWith("60") && digits.length >= 10 && digits.length <= 13) {
    return { ok: true, e164Digits: digits };
  }

  return {
    ok: false,
    reason: "Ambiguous destination country; use +country format (e.g. +60123456789).",
  };
}

/** wa.me digits only, no +. Throws DomainError for invalid destinations. */
export function requireWhatsappRecipient(rawPhone: string): string {
  const result = normalizeWhatsappRecipient(rawPhone);
  if (!result.ok) {
    throw new DomainError("VALIDATION", result.reason);
  }
  return result.e164Digits;
}