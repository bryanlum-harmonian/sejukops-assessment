/** Shared file constraints (client UX + server/RPC + storage bucket). */

export const ALLOWED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "video/mp4",
  "video/webm",
  "application/pdf",
] as const;

export type AllowedMimeType = (typeof ALLOWED_MIME_TYPES)[number];

export const MAX_EVIDENCE_FILES = 6;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_PDF_BYTES = 10 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 20 * 1024 * 1024;

export function maxBytesFor(mime: string): number {
  if (mime.startsWith("image/")) return MAX_IMAGE_BYTES;
  if (mime === "application/pdf") return MAX_PDF_BYTES;
  if (mime.startsWith("video/")) return MAX_VIDEO_BYTES;
  return 0;
}

/**
 * Evidence slots a technician can still fill.
 *
 * `attachedCount` is the evidence already registered on the order. `inFlightCount` is the uploads
 * that are queued, uploading or registering and therefore not attached yet. A finished upload is
 * already in `attachedCount`, so it must never be counted a second time here.
 */
export function remainingEvidenceSlots(attachedCount: number, inFlightCount: number): number {
  return Math.max(0, MAX_EVIDENCE_FILES - attachedCount - inFlightCount);
}

export function validateEvidenceFile(file: { type: string; size: number; name: string }): string | null {
  if (!ALLOWED_MIME_TYPES.includes(file.type as AllowedMimeType)) {
    return `${file.name}: only JPEG, PNG, WebP, MP4, WebM and PDF are allowed.`;
  }
  const limit = maxBytesFor(file.type);
  if (file.size <= 0 || file.size > limit) {
    return `${file.name}: file must be between 1 byte and ${Math.round(limit / (1024 * 1024))} MB.`;
  }
  return null;
}

/**
 * Inspect magic bytes for common formats. This is a best-effort integrity
 * check; the storage bucket also enforces MIME/size and RLS.
 */
export async function hasValidFileSignature(file: File): Promise<boolean> {
  const buffer = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const hex = Array.from(buffer)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  switch (file.type) {
    case "image/jpeg":
      return hex.startsWith("ffd8ff");
    case "image/png":
      return hex.startsWith("89504e470d0a1a0a");
    case "image/webp":
      return hex.startsWith("52494646") && hex.slice(16, 24) === "57454250";
    case "application/pdf":
      return hex.startsWith("25504446");
    case "video/mp4":
      return hex.slice(8, 16) === "66747970";
    case "video/webm":
      return hex.startsWith("1a45dfa3");
    default:
      return false;
  }
}

export function extensionFor(mime: string): string {
  switch (mime) {
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    case "video/mp4":
      return "mp4";
    case "video/webm":
      return "webm";
    case "application/pdf":
      return "pdf";
    default:
      return "bin";
  }
}

/** Path must match storage policy: orders/<order_uuid>/<random>.<ext> */
export function buildEvidenceObjectPath(orderId: string, mime: string): string {
  return `orders/${orderId}/${crypto.randomUUID()}.${extensionFor(mime)}`;
}