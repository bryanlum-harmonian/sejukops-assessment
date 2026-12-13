"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import type { AttachmentRow } from "@/lib/supabase/database.types";
import { removeAttachmentAction } from "@/lib/actions/orders";
import { Button, formatBytes } from "@/components/ui/primitives";

export function AttachmentList({
  attachments,
  canRemove,
  orderId,
}: {
  attachments: AttachmentRow[];
  canRemove: boolean;
  orderId: string;
}) {
  // The page data is the source of truth and is refreshed after every upload or removal, so the list
  // is derived from it. Only files removed here are hidden at once, before that refresh arrives.
  const [removedIds, setRemovedIds] = useState<ReadonlySet<string>>(new Set());
  const items = attachments.filter((attachment) => !removedIds.has(attachment.id));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [preview, setPreview] = useState<{ url: string; name: string; mime: string } | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  // The dialog takes focus when it opens, closes with Escape, and hands focus back to its button.
  useEffect(() => {
    if (!preview) return;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPreview(null);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      openerRef.current?.focus();
    };
  }, [preview]);

  async function openPreview(attachment: AttachmentRow, opener: HTMLElement) {
    setError(null);
    openerRef.current = opener;
    try {
      // A fresh short-lived link on every click, so an old page never shows an expired link.
      const response = await fetch(
        `/api/attachments/signed-url?attachmentId=${encodeURIComponent(attachment.id)}`
      );
      if (!response.ok) {
        setError("Preview is unavailable or you no longer have access.");
        return;
      }
      const data = (await response.json()) as { url: string; fileName: string; mimeType: string };
      setPreview({ url: data.url, name: data.fileName, mime: data.mimeType });
    } catch {
      setError("Connection problem. The preview could not be loaded; try again.");
    }
  }

  return (
    <div className="mt-3">
      <ul className="space-y-2">
        {items.map((attachment) => (
          <li
            key={attachment.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm"
          >
            <div className="min-w-0">
              <p className="truncate font-medium text-slate-800">{attachment.file_name}</p>
              <p className="text-xs text-slate-500">
                {fileKind(attachment.mime_type)} · {formatBytes(attachment.size_bytes)}
              </p>
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="secondary"
                aria-label={`Preview ${attachment.file_name}`}
                onClick={(event) => void openPreview(attachment, event.currentTarget)}
              >
                Preview
              </Button>
              {canRemove ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={pending}
                  aria-label={`Remove ${attachment.file_name}`}
                  onClick={() => {
                    startTransition(async () => {
                      let result: Awaited<ReturnType<typeof removeAttachmentAction>>;
                      try {
                        result = await removeAttachmentAction({
                          attachmentId: attachment.id,
                          orderId,
                        });
                      } catch {
                        setError("Connection problem. The file was not removed; try again.");
                        return;
                      }
                      if (result.ok) {
                        setRemovedIds((prev) => new Set(prev).add(attachment.id));
                      } else {
                        setError(result.error?.message ?? "Could not remove the file.");
                      }
                    });
                  }}
                >
                  Remove
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {error ? <p role="alert" className="mt-2 text-sm text-red-700">{error}</p> : null}
      {preview ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${preview.name}`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setPreview(null)}
        >
          <div className="max-h-[90vh] max-w-3xl overflow-auto rounded-lg bg-white p-4" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between gap-4">
              <p className="truncate text-sm font-medium">{preview.name}</p>
              <button
                ref={closeRef}
                type="button"
                onClick={() => setPreview(null)}
                className="inline-flex min-h-11 items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
              >
                Close
              </button>
            </div>
            {preview.mime.startsWith("image/") ? (
              // Signed URL is short-lived and authorized; no public bucket.
              // eslint-disable-next-line @next/next/no-img-element
              <img src={preview.url} alt={preview.name} className="max-h-[70vh] w-auto" />
            ) : preview.mime.startsWith("video/") ? (
              <video src={preview.url} controls className="max-h-[70vh] w-full">
                <track kind="captions" />
              </video>
            ) : (
              <a href={preview.url} target="_blank" rel="noopener noreferrer" className="text-blue-700 underline">
                Open PDF in a new tab
              </a>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function fileKind(mimeType: string): string {
  if (mimeType.startsWith("image/")) return "Photo";
  if (mimeType.startsWith("video/")) return "Video";
  if (mimeType === "application/pdf") return "PDF";
  return mimeType;
}

export function EvidenceCounter({ count, max = 6 }: { count: number; max?: number }) {
  return (
    <p className="text-sm text-slate-600" aria-live="polite">
      {count}/{max} files
    </p>
  );
}