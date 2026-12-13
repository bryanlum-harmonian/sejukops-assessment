/**
 * Shared customer phone shape validation (client + server).
 * This is deliberately conservative: punctuation alone is not a phone number,
 * and the destination country is never guessed. WhatsApp normalization remains
 * a separate, stricter step before an external draft can be built.
 */
export function isValidCustomerPhone(raw: string): boolean {
  const value = raw.trim();
  if (value.length < 7 || value.length > 20) return false;
  if (!/^\+?[0-9][0-9\s()/-]{5,18}[0-9]$/.test(value)) return false;
  const digits = value.replace(/\D/g, "");
  return digits.length >= 8 && digits.length <= 15;
}

export const CUSTOMER_PHONE_ERROR =
  "Enter a valid phone number with 8–15 digits (for example +60123456789).";