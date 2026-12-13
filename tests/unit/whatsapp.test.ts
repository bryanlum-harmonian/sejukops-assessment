import { describe, expect, it } from "vitest";
import { isSyntheticDemoPhone, normalizeWhatsappRecipient } from "@/lib/notifications/phone";
import {
  buildWhatsappDraft,
  formatJobDoneTimestamp,
  renderCustomerJobDoneMessage,
} from "@/lib/notifications/whatsapp";

describe("WhatsApp notification safety (T10)", () => {
  it("normalizes Malaysian local numbers", () => {
    expect(normalizeWhatsappRecipient("0123456789")).toEqual({
      ok: true,
      e164Digits: "60123456789",
    });
    expect(normalizeWhatsappRecipient("+6012-345 6789")).toEqual({
      ok: true,
      e164Digits: "60123456789",
    });
  });

  it("rejects ambiguous/invalid destinations instead of guessing", () => {
    expect(normalizeWhatsappRecipient("1234567").ok).toBe(false);
    expect(normalizeWhatsappRecipient("03-1234567").ok).toBe(false);
    expect(normalizeWhatsappRecipient("").ok).toBe(false);
  });

  it("renders message from actual persisted values", () => {
    const message = renderCustomerJobDoneMessage({
      customerName: "Ahmad",
      orderNo: "ORDER1234",
      technicianName: "Ali",
      completedAtIso: "2026-12-11T03:32:00.000Z",
    });
    expect(message).toContain("Hi Ahmad,");
    expect(message).toContain("ORDER1234");
    expect(message).toContain("Technician Ali");
    expect(message).toContain("11 Dec 2026");
    expect(message).not.toContain("sent");
    // The brief's four lines, with the same time text the database stores in the draft.
    expect(message).toBe(
      "Hi Ahmad,\nJob ORDER1234 has been completed by Technician Ali at 11 Dec 2026, 11:32 AM.\nPlease check and leave feedback.\nThank you!"
    );
  });

  it("formats the job-done time like the stored draft, including noon and midnight", () => {
    expect(formatJobDoneTimestamp("2026-12-11T04:00:00.000Z")).toBe("11 Dec 2026, 12:00 PM");
    expect(formatJobDoneTimestamp("2026-12-11T16:05:00.000Z")).toBe("12 Dec 2026, 12:05 AM");
    expect(formatJobDoneTimestamp("2026-09-01T01:09:00.000Z")).toBe("01 Sep 2026, 09:09 AM");
  });

  it("URL-encodes message and disables synthetic demo sending", () => {
    const message = "Hi Ahmad,\nJob ORDER1234 done.";
    const draft = buildWhatsappDraft({
      messageText: message,
      recipientPhone: "+60123456789",
      allowExternal: true,
      isSyntheticDemo: true,
    });
    expect(draft.url).toBeNull();
    expect(draft.externalAllowed).toBe(false);
    expect(draft.disabledReason).toMatch(/synthetic demo/i);
    // A reviewer can still see a deep link with the message pre-filled, but it names no phone
    // number, so copying it can never start a chat with a demo customer.
    expect(draft.previewUrl).toBe("https://wa.me/?text=Hi%20Ahmad%2C%0AJob%20ORDER1234%20done.");
    expect(draft.previewUrl).not.toContain("60123456789");
  });

  it("treats the synthetic phone block as synthetic in every accepted spelling", () => {
    for (const recipientPhone of [
      "+60120000012",
      "60120000012",
      "0120000012",
      "012-0000012",
      "012 000 0012",
    ]) {
      expect(isSyntheticDemoPhone(recipientPhone), recipientPhone).toBe(true);
      // Even if the caller forgets the synthetic flag and external WhatsApp is on.
      const draft = buildWhatsappDraft({
        messageText: "Hello",
        recipientPhone,
        allowExternal: true,
        isSyntheticDemo: false,
      });
      expect(draft.url, recipientPhone).toBeNull();
      expect(draft.externalAllowed, recipientPhone).toBe(false);
      expect(draft.previewUrl, recipientPhone).toBe("https://wa.me/?text=Hello");
    }
    expect(isSyntheticDemoPhone("+60123456789")).toBe(false);
    expect(isSyntheticDemoPhone("0123456789")).toBe(false);
  });

  it("creates a draft link only when explicitly allowed and valid", () => {
    const draft = buildWhatsappDraft({
      messageText: "Hello & welcome",
      recipientPhone: "+60123456789",
      allowExternal: true,
      isSyntheticDemo: false,
    });
    expect(draft.url).toBe("https://wa.me/60123456789?text=Hello%20%26%20welcome");
    expect(draft.previewUrl).toBe(draft.url);
    expect(draft.externalAllowed).toBe(true);
  });

  it("shows a number-free deep link and does not open anything while external WhatsApp is off", () => {
    const draft = buildWhatsappDraft({
      messageText: "Hello",
      recipientPhone: "+60123456789",
      allowExternal: false,
      isSyntheticDemo: false,
    });
    expect(draft.url).toBeNull();
    expect(draft.previewUrl).toBe("https://wa.me/?text=Hello");
    expect(draft.previewUrl).not.toContain("60123456789");
    expect(draft.disabledReason).toMatch(/disabled in this environment/i);
  });

  it("has no deep link at all when the number cannot be used", () => {
    for (const recipientPhone of ["1234567", "", null]) {
      const draft = buildWhatsappDraft({
        messageText: "Hello",
        recipientPhone,
        allowExternal: true,
        isSyntheticDemo: false,
      });
      expect(draft.url).toBeNull();
      expect(draft.previewUrl).toBeNull();
      expect(draft.recipientValid).toBe(false);
    }
  });
});
