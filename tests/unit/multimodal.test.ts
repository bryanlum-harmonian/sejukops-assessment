import { describe, expect, it } from "vitest";
import {
  extractJsonObject,
  validateDocumentInput,
  validateExtraction,
} from "@/lib/ai/multimodal";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00]);
const webp = new TextEncoder().encode("RIFFxxxxWEBP");
const pdf = new TextEncoder().encode("%PDF-1.4 synthetic");

describe("document input validation", () => {
  it("accepts supported types with matching signatures", () => {
    expect(validateDocumentInput({ mimeType: "image/png", size: png.length, bytes: png })).toMatchObject({ ok: true });
    expect(validateDocumentInput({ mimeType: "image/jpeg", size: jpeg.length, bytes: jpeg })).toMatchObject({ ok: true });
    expect(validateDocumentInput({ mimeType: "image/webp", size: webp.length, bytes: webp })).toMatchObject({ ok: true });
    expect(validateDocumentInput({ mimeType: "application/pdf", size: pdf.length, bytes: pdf })).toMatchObject({ ok: true });
  });

  it("rejects mismatched magic bytes, unsupported types and oversized files", () => {
    expect(validateDocumentInput({ mimeType: "image/png", size: jpeg.length, bytes: jpeg }).ok).toBe(false);
    expect(validateDocumentInput({ mimeType: "application/pdf", size: 4, bytes: new Uint8Array([1, 2, 3, 4]) }).ok).toBe(false);
    expect(validateDocumentInput({ mimeType: "audio/wav", size: 4, bytes: new Uint8Array([1, 2, 3, 4]) }).ok).toBe(false);
    expect(
      validateDocumentInput({
        mimeType: "application/pdf",
        size: 4 * 1024 * 1024 + 1,
        bytes: new Uint8Array(4 * 1024 * 1024 + 1),
      }).ok
    ).toBe(false);
    expect(validateDocumentInput({ mimeType: "application/pdf", size: 0, bytes: new Uint8Array() }).ok).toBe(false);
  });
});

describe("document extraction response validation", () => {
  const valid = {
    customerName: "Synthetic Customer",
    serviceType: "Cleaning",
    serviceDetails: "Cleaned two units",
    amountMyr: 120.5,
    documentDate: "11 Dec 2026",
    confidence: "medium",
    uncertainty: "Verify amount against the order.",
  };

  it("accepts a strict extraction with null for unknown fields", () => {
    expect(validateExtraction(valid)).toEqual(valid);
    expect(validateExtraction({ ...valid, customerName: null, amountMyr: null })).toMatchObject({
      customerName: null,
      amountMyr: null,
    });
  });

  it("rejects extra keys, invalid confidence and impossible amounts", () => {
    expect(validateExtraction({ ...valid, orderId: "x" })).toBeNull();
    expect(validateExtraction({ ...valid, confidence: "certain" })).toBeNull();
    expect(validateExtraction({ ...valid, amountMyr: -1 })).toBeNull();
    expect(validateExtraction({ ...valid, amountMyr: Number.POSITIVE_INFINITY })).toBeNull();
    expect(validateExtraction({ ...valid, customerName: 42 })).toBeNull();
  });

  it("extracts only the first JSON object envelope and rejects malformed JSON", () => {
    expect(extractJsonObject(`prefix ${JSON.stringify(valid)} suffix`)).toEqual(valid);
    expect(extractJsonObject("not json")).toBeNull();
  });
});