"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  completeOrderAction,
  registerAttachmentAction,
  removeAttachmentAction,
} from "@/lib/actions/orders";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { formatMalaysiaDateTime } from "@/lib/domain/dates";
import { formatMyr, MAX_ALLOWED_SEN, parseMyrToSen } from "@/lib/domain/money";
import { paymentMethodLabel } from "@/lib/domain/payment-methods";
import type { AttachmentRow } from "@/lib/supabase/database.types";
import {
  Alert,
  Button,
  Card,
  FieldError,
  Input,
  Label,
  Select,
  Textarea,
  formatBytes,
} from "@/components/ui/primitives";
import {
  buildEvidenceObjectPath,
  hasValidFileSignature,
  MAX_EVIDENCE_FILES,
  remainingEvidenceSlots,
  validateEvidenceFile,
} from "@/lib/storage/validation";

interface PendingUpload {
  id: string;
  file: File;
  status: "queued" | "uploading" | "registering" | "done" | "error";
  error?: string;
}

const PAYMENT_METHODS = [
  { value: "cash", label: "Cash" },
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "card", label: "Card" },
  { value: "e_wallet", label: "E-wallet" },
  { value: "other", label: "Other" },
] as const;

const UPLOAD_STATUS_TEXT = {
  queued: "Waiting…",
  uploading: "Uploading…",
  registering: "Saving…",
  done: "Attached",
  error: "Failed",
} as const;

// Fields in the order they appear, so a failed submit can take the technician to the first problem.
const ERROR_TARGETS: [field: string, elementId: string][] = [
  ["workDone", "workDone"],
  ["extraCharges", "extraCharges"],
  ["uploads", "evidence-section"],
  ["paymentAmount", "paymentAmount"],
  ["paymentMethod", "paymentMethod"],
  ["receipt", "receipt-section"],
];

function revealFirstError(errors: Record<string, string>) {
  const target = ERROR_TARGETS.find(([field]) => errors[field]);
  if (!target) return;
  const element = document.getElementById(target[1]);
  element?.scrollIntoView({ block: "center", behavior: "smooth" });
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
    element.focus({ preventScroll: true });
  }
}

export function CompleteJobForm({
  orderId,
  version,
  quotedPriceSen,
  orderNo,
  technicianName,
  existingAttachments,
}: {
  orderId: string;
  version: number;
  quotedPriceSen: number;
  orderNo: string;
  technicianName: string;
  existingAttachments: AttachmentRow[];
}) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const receiptInputRef = useRef<HTMLInputElement>(null);
  const noEvidenceRef = useRef<HTMLDivElement>(null);
  const [workDone, setWorkDone] = useState("");
  const [extraCharges, setExtraCharges] = useState("0");
  const [remarks, setRemarks] = useState("");
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [receipt, setReceipt] = useState<{
    id: string;
    fileName: string;
    status: "uploading" | "registering" | "done" | "error";
    error?: string;
  } | null>(null);
  const [uploads, setUploads] = useState<PendingUpload[]>([]);
  // The page data (`existingAttachments`) is the source of truth. It is refreshed after every upload
  // or removal, wherever it happens: in this form or in the Evidence card. A file added here is also
  // kept locally so the counter moves in the same render as "Attached", but only until the refreshed
  // page data lists it. Once the server has listed a file, a later removal elsewhere must win, so a
  // local copy of a file the server has ever listed is never shown. A receipt removed here is hidden
  // at once for the same reason.
  const [addedHere, setAddedHere] = useState<AttachmentRow[]>([]);
  const [removedHere, setRemovedHere] = useState<ReadonlySet<string>>(new Set());
  const seenOnServer = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const attachment of existingAttachments) seenOnServer.current.add(attachment.id);
  }, [existingAttachments]);
  const attachments = useMemo(() => {
    const serverIds = new Set(existingAttachments.map((attachment) => attachment.id));
    const notYetListed = addedHere.filter(
      (attachment) => !serverIds.has(attachment.id) && !seenOnServer.current.has(attachment.id)
    );
    return [...existingAttachments, ...notYetListed].filter(
      (attachment) => !removedHere.has(attachment.id)
    );
  }, [existingAttachments, addedHere, removedHere]);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [confirmNoEvidence, setConfirmNoEvidence] = useState(false);
  const [pending, startTransition] = useTransition();
  const [completed, setCompleted] = useState<{
    finalAmountSen: number;
    completedAt: string;
    paymentAmountSen?: number | null;
    paymentMethod?: string | null;
    paymentStatus?: "none" | "recorded" | "unavailable";
  } | null>(null);

  const evidenceCount = attachments.filter((a) => a.purpose === "evidence").length;
  const evidenceAttachments = attachments.filter((a) => a.purpose === "evidence");
  const existingReceipt = attachments.find((a) => a.purpose === "receipt") ?? null;
  const pendingCount = uploads.filter(
    (u) => u.status === "queued" || u.status === "uploading" || u.status === "registering"
  ).length;
  const receiptPending = receipt?.status === "uploading" || receipt?.status === "registering";
  const receiptFailed = receipt?.status === "error";
  const [removingReceipt, setRemovingReceipt] = useState(false);
  const extraSen = useMemo(() => {
    try {
      return parseMyrToSen(extraCharges || "0");
    } catch {
      return null;
    }
  }, [extraCharges]);
  const paymentSen = useMemo(() => {
    if (!paymentAmount.trim()) return null;
    try {
      return parseMyrToSen(paymentAmount);
    } catch {
      return null;
    }
  }, [paymentAmount]);
  const finalSen = extraSen === null ? null : quotedPriceSen + extraSen;
  const finalTooHigh = finalSen !== null && finalSen > MAX_ALLOWED_SEN;
  const paymentTooHigh =
    paymentSen !== null && finalSen !== null && paymentSen > finalSen;

  async function handleFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    setError(null);
    // Finished uploads are already in `evidenceCount`; only in-flight ones still need a slot.
    const availableSlots = remainingEvidenceSlots(evidenceCount, pendingCount);
    if (availableSlots === 0) {
      setError(`A job can have at most ${MAX_EVIDENCE_FILES} evidence files.`);
      return;
    }

    // Check every selected file first, so a file that will be rejected never uses up a free slot.
    const checked = Array.from(fileList).map((file) => ({
      id: crypto.randomUUID(),
      file,
      validationError: validateEvidenceFile(file),
    }));
    const valid = checked.filter((entry) => !entry.validationError);
    const accepted = valid.slice(0, availableSlots);
    const notAdded = valid.length - accepted.length;
    if (notAdded > 0) {
      setError(
        `A job can have at most ${MAX_EVIDENCE_FILES} evidence files, so ${notAdded} of the files you selected ${
          notAdded === 1 ? "was" : "were"
        } not added.`
      );
    }

    const rejected = checked.filter((entry) => entry.validationError);
    if (rejected.length > 0) {
      setUploads((prev) => [
        ...prev,
        ...rejected.map((entry) => ({
          id: entry.id,
          file: entry.file,
          status: "error" as const,
          error: entry.validationError ?? undefined,
        })),
      ]);
    }
    for (const entry of accepted) {
      setUploads((prev) => [...prev, { id: entry.id, file: entry.file, status: "queued" }]);
      void uploadOne(entry.id, entry.file);
    }
  }

  async function uploadOne(id: string, file: File) {
    try {
      const signatureOk = await hasValidFileSignature(file);
      if (!signatureOk) {
        setUploads((prev) =>
          prev.map((u) =>
            u.id === id
              ? { ...u, status: "error", error: "File content does not match its type." }
              : u
          )
        );
        return;
      }

      setUploads((prev) => prev.map((u) => (u.id === id ? { ...u, status: "uploading" } : u)));
      const objectPath = buildEvidenceObjectPath(orderId, file.type);
      const supabase = getSupabaseBrowserClient();
      const { error: uploadError } = await supabase.storage
        .from("job-evidence")
        .upload(objectPath, file, {
          contentType: file.type,
          upsert: false,
        });
      if (uploadError) {
        setUploads((prev) =>
          prev.map((u) =>
            u.id === id
              ? { ...u, status: "error", error: "Upload failed. Check your connection and retry." }
              : u
          )
        );
        return;
      }

      setUploads((prev) => prev.map((u) => (u.id === id ? { ...u, status: "registering" } : u)));
      const result = await registerAttachmentAction({
        orderId,
        objectPath,
        fileName: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        purpose: "evidence",
      });
      if (!result.ok) {
        // Best-effort cleanup of the orphaned object (storage delete policy
        // allows only the uploader while In Progress).
        await supabase.storage.from("job-evidence").remove([objectPath]);
        setUploads((prev) =>
          prev.map((u) =>
            u.id === id
              ? { ...u, status: "error", error: result.error?.message ?? "Could not register file." }
              : u
          )
        );
        return;
      }
      setAddedHere((prev) => [
        ...prev,
        {
          id: result.data!.id,
          order_id: orderId,
          object_path: objectPath,
          file_name: file.name,
          mime_type: file.type,
          size_bytes: file.size,
          purpose: "evidence",
          uploaded_by: "",
          uploaded_at: new Date().toISOString(),
        },
      ]);
      setUploads((prev) => prev.map((u) => (u.id === id ? { ...u, status: "done" } : u)));
    } catch {
      setUploads((prev) =>
        prev.map((u) =>
          u.id === id ? { ...u, status: "error", error: "Upload failed unexpectedly." } : u
        )
      );
    }
  }

  async function handleReceipt(file: File | null) {
    if (!file) return;
    setError(null);
    if (existingReceipt) {
      setReceipt({
        id: "",
        fileName: file.name,
        status: "error",
        error: "Remove the current receipt before adding a replacement.",
      });
      return;
    }
    const validationError = validateEvidenceFile(file);
    if (validationError) {
      setReceipt({ id: "", fileName: file.name, status: "error", error: validationError });
      return;
    }

    setReceipt({ id: "", fileName: file.name, status: "uploading" });
    try {
      if (!(await hasValidFileSignature(file))) {
        setReceipt({
          id: "",
          fileName: file.name,
          status: "error",
          error: "File content does not match its type.",
        });
        return;
      }
      const objectPath = buildEvidenceObjectPath(orderId, file.type);
      const supabase = getSupabaseBrowserClient();
      const { error: uploadError } = await supabase.storage
        .from("job-evidence")
        .upload(objectPath, file, { contentType: file.type, upsert: false });
      if (uploadError) {
        setReceipt({
          id: "",
          fileName: file.name,
          status: "error",
          error: "Receipt upload failed. Check your connection and retry.",
        });
        return;
      }
      setReceipt({ id: "", fileName: file.name, status: "registering" });
      const result = await registerAttachmentAction({
        orderId,
        objectPath,
        fileName: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        purpose: "receipt",
      });
      if (!result.ok || !result.data) {
        await supabase.storage.from("job-evidence").remove([objectPath]);
        setReceipt({
          id: "",
          fileName: file.name,
          status: "error",
          error: result.error?.message ?? "Could not register the receipt.",
        });
        return;
      }
      setAddedHere((prev) => [
        ...prev,
        {
          id: result.data!.id,
          order_id: orderId,
          object_path: objectPath,
          file_name: file.name,
          mime_type: file.type,
          size_bytes: file.size,
          purpose: "receipt",
          uploaded_by: "",
          uploaded_at: new Date().toISOString(),
        },
      ]);
      setReceipt({ id: result.data.id, fileName: file.name, status: "done" });
    } catch {
      setReceipt({
        id: "",
        fileName: file.name,
        status: "error",
        error: "Receipt upload failed unexpectedly.",
      });
    }
  }

  async function removeReceipt(attachmentId: string) {
    const target = attachments.find((attachment) => attachment.id === attachmentId);
    if (!target) {
      setError("Receipt not found. Refresh and try again.");
      return;
    }
    setRemovingReceipt(true);
    setError(null);
    const result = await removeAttachmentAction({ attachmentId, orderId });
    setRemovingReceipt(false);
    if (!result.ok) {
      setError(result.error?.message ?? "Could not remove the receipt.");
      return;
    }
    // Metadata is already removed; best-effort object cleanup avoids leaving
    // private orphan files after an explicit removal.
    await getSupabaseBrowserClient()
      .storage.from("job-evidence")
      .remove([target.object_path])
      .catch(() => null);
    // Hide it now; the refreshed page data stops listing it. Drop any local copy too, so it cannot return.
    setAddedHere((prev) => prev.filter((attachment) => attachment.id !== attachmentId));
    setRemovedHere((prev) => new Set(prev).add(attachmentId));
    setReceipt(null);
    setFieldErrors((prev) => ({ ...prev, receipt: "" }));
  }

  if (completed) {
    // Shown at once after saving. The page then reloads its data and the stored Job Done card
    // (same fields, read from the database) takes this card's place at the top.
    return (
      <Card>
        <h3 className="text-base font-semibold text-slate-900">Job Done</h3>
        <div className="mt-2">
          <Alert tone="success">Saved. The manager has been notified.</Alert>
        </div>
        <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
          <DoneItem label="Order ID" value={orderNo} />
          <DoneItem label="Final Amount" value={formatMyr(completed.finalAmountSen)} strong />
          <DoneItem label="Timestamp" value={formatMalaysiaDateTime(completed.completedAt)} />
          <DoneItem label="Technician Name" value={technicianName} />
          <DoneItem label="Photos / files" value={String(evidenceCount)} />
          {completed.paymentStatus === "recorded" ? (
            <DoneItem
              label="Payment"
              value={`${formatMyr(completed.paymentAmountSen ?? 0)} · ${paymentMethodLabel(completed.paymentMethod)}`}
            />
          ) : null}
          {completed.paymentStatus === "unavailable" ? (
            <div className="sm:col-span-2">
              <dt className="text-xs uppercase text-slate-500">Payment</dt>
              <dd className="font-medium text-amber-800">
                Job Done is saved, but the payment could not be read back. Reload this page to check it.
              </dd>
            </div>
          ) : null}
        </dl>
      </Card>
    );
  }

  return (
    <Card>
      <h3 className="text-base font-semibold text-slate-900">Complete service</h3>
      <dl className="mt-3 grid gap-3 rounded-md bg-slate-50 p-3 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-slate-500">Order ID</dt>
          <dd className="font-semibold text-slate-900">{orderNo}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Technician Name</dt>
          <dd className="font-semibold text-slate-900">{technicianName}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Timestamp</dt>
          <dd className="text-slate-700">Recorded when you press Mark Job Done</dd>
        </div>
      </dl>

      <form
        className="mt-4 space-y-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (pending) return;
          const errors: Record<string, string> = {};
          if (!workDone.trim()) errors.workDone = "Work done is required.";
          if (extraSen === null) errors.extraCharges = "Enter the extra charges in RM, for example 30 or 30.50 (0 if none).";
          if (finalTooHigh) {
            errors.extraCharges = "Quote plus extras exceeds the allowed maximum.";
          }
          if (paymentAmount.trim() && (paymentSen === null || paymentSen <= 0)) {
            errors.paymentAmount = "Enter a payment amount greater than zero.";
          }
          if (paymentTooHigh) {
            errors.paymentAmount = "Payment cannot exceed the final job amount.";
          }
          if (paymentSen !== null && paymentSen > 0 && !paymentMethod) {
            errors.paymentMethod = "Select a payment method.";
          }
          if (pendingCount > 0) errors.uploads = "Wait for uploads to finish before submitting.";
          if (receiptPending) errors.receipt = "Wait for the receipt upload to finish.";
          // A failed optional receipt must not block an unpaid completion.
          if (paymentSen !== null && paymentSen > 0 && receiptFailed) {
            errors.receipt =
              receipt?.error ?? "Remove the failed receipt or retry before recording payment.";
          }
          const hasStagedReceipt = Boolean(existingReceipt || receipt?.status === "done");
          if (!(paymentSen !== null && paymentSen > 0) && hasStagedReceipt) {
            errors.receipt =
              "Enter a payment amount before submitting, or remove the staged receipt.";
          }
          if (Object.keys(errors).length > 0) {
            setFieldErrors(errors);
            revealFirstError(errors);
            return;
          }
          if (evidenceCount === 0 && !confirmNoEvidence) {
            setConfirmNoEvidence(true);
            requestAnimationFrame(() =>
              noEvidenceRef.current?.scrollIntoView({ block: "center", behavior: "smooth" })
            );
            return;
          }
          setFieldErrors({});
          setError(null);
          const receiptAttachmentId =
            paymentSen && paymentSen > 0
              ? receipt?.status === "done"
                ? receipt.id
                : existingReceipt?.id ?? null
              : null;
          if (paymentSen !== null && paymentSen > 0 && receiptAttachmentId === null && existingReceipt) {
            setFieldErrors({
              receipt: "The receipt is not linked to this payment. Remove it or retry the upload.",
            });
            return;
          }
          startTransition(async () => {
            let result: Awaited<ReturnType<typeof completeOrderAction>>;
            try {
              result = await completeOrderAction({
                orderId,
                expectedVersion: version,
                workDone,
                extraCharges: extraCharges || "0",
                remarks: remarks || null,
                paymentAmount: paymentSen !== null && paymentSen > 0 ? paymentAmount : null,
                paymentMethod: paymentSen !== null && paymentSen > 0 ? paymentMethod : null,
                receiptAttachmentId,
              });
            } catch {
              // A dropped connection rejects the action. Keep everything typed so nothing is lost.
              setError(
                "Connection problem. Your entries are still here. Check your connection and press Mark Job Done again. If the job was already saved, reload the page to see it."
              );
              return;
            }
            if (result.ok && result.data) {
              setCompleted(result.data);
              window.scrollTo({ top: 0, behavior: "smooth" });
              router.refresh();
            } else if (result.error?.code === "CONFLICT") {
              // Someone changed the job meanwhile. Load the new version but keep every entry.
              router.refresh();
              setError(
                "This job was changed while you were filling in the form, for example a new appointment time. Your entries are kept: check the job details, then press Mark Job Done again."
              );
            } else {
              setError(
                result.error?.message ??
                  "The job changed or the request failed. Refresh and review the current state."
              );
            }
          });
        }}
      >
        <div>
          <Label htmlFor="workDone">Work Done *</Label>
          <Textarea
            id="workDone"
            maxLength={4000}
            value={workDone}
            onChange={(e) => setWorkDone(e.target.value)}
            aria-invalid={Boolean(fieldErrors.workDone)}
          />
          <FieldError message={fieldErrors.workDone} />
        </div>

        <div>
          <Label htmlFor="extraCharges">Extra Charges (RM)</Label>
          <Input
            id="extraCharges"
            inputMode="decimal"
            autoComplete="off"
            maxLength={12}
            value={extraCharges}
            onChange={(e) => setExtraCharges(e.target.value)}
            aria-invalid={Boolean(fieldErrors.extraCharges)}
          />
          <FieldError message={fieldErrors.extraCharges} />
        </div>

        <div id="evidence-section">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="evidence">Upload photos / video / PDF (max {MAX_EVIDENCE_FILES})</Label>
            <span className="shrink-0 text-sm text-slate-600" aria-live="polite">
              {evidenceCount}/{MAX_EVIDENCE_FILES} files
            </span>
          </div>
          <input
            ref={fileInputRef}
            id="evidence"
            type="file"
            accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,application/pdf"
            multiple
            className="sr-only"
            onChange={(e) => {
              void handleFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            capture="environment"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => {
              void handleFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <div className="mt-1 flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={remainingEvidenceSlots(evidenceCount, pendingCount) === 0 || pending}
              onClick={() => cameraInputRef.current?.click()}
            >
              Take photo
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={remainingEvidenceSlots(evidenceCount, pendingCount) === 0 || pending}
              onClick={() => fileInputRef.current?.click()}
            >
              Choose files
            </Button>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Optional. Photos up to 5 MB, PDFs up to 10 MB, videos (MP4 or WebM) up to 20 MB. Files are
            stored privately.
          </p>
          <FieldError message={fieldErrors.uploads} />
          {evidenceAttachments.length > 0 ? (
            <ul className="mt-2 space-y-1">
              {evidenceAttachments.map((attachment) => (
                <li key={attachment.id} className="break-all text-xs text-teal-700">
                  {attachment.file_name} — attached
                </li>
              ))}
            </ul>
          ) : null}
          {/* Finished uploads are listed above with the attached files, so only work in progress
              and failures show here. A file removed later then disappears from one list only. */}
          {uploads.some((upload) => upload.status !== "done") ? (
            <ul className="mt-2 space-y-1">
              {uploads
                .filter((upload) => upload.status !== "done")
                .map((upload) => (
                  <li key={upload.id} className="break-all text-xs">
                    <span className="font-medium text-slate-700">{upload.file.name}</span>{" "}
                    <span className="text-slate-500">({formatBytes(upload.file.size)})</span>{" — "}
                    <span className={upload.status === "error" ? "text-red-700" : "text-slate-600"}>
                      {upload.status === "error" ? upload.error : UPLOAD_STATUS_TEXT[upload.status]}
                    </span>
                  </li>
                ))}
            </ul>
          ) : null}
        </div>

        <div className="rounded-md bg-slate-50 p-3 text-sm" aria-live="polite">
          <p className="font-medium text-slate-700">Final Amount (auto-calculated)</p>
          <p className="mt-1 text-lg font-semibold tabular-nums text-slate-900">
            {finalSen === null ? "—" : formatMyr(finalSen)}
          </p>
          <p className="text-xs text-slate-500">
            Quoted Price {formatMyr(quotedPriceSen)} + Extra Charges{" "}
            {extraSen === null ? "—" : formatMyr(extraSen)}
          </p>
        </div>

        <div>
          <Label htmlFor="remarks">Remarks</Label>
          <Textarea
            id="remarks"
            maxLength={2000}
            value={remarks}
            onChange={(e) => setRemarks(e.target.value)}
          />
        </div>

        <fieldset className="rounded-md border border-slate-200 p-3">
          <legend className="px-1 text-sm font-medium text-slate-700">
            Payment received (optional)
          </legend>
          <p className="text-xs text-slate-500">
            Record money you have already received. Leave blank if the customer has not paid.
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="paymentAmount">Payment Amount (RM)</Label>
              <Input
                id="paymentAmount"
                inputMode="decimal"
                autoComplete="off"
                maxLength={12}
                placeholder="e.g. 150.50"
                value={paymentAmount}
                onChange={(e) => setPaymentAmount(e.target.value)}
                aria-invalid={Boolean(fieldErrors.paymentAmount)}
              />
              <FieldError message={fieldErrors.paymentAmount} />
            </div>
            <div>
              <Label htmlFor="paymentMethod">Payment Method</Label>
              <Select
                id="paymentMethod"
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
              >
                {PAYMENT_METHODS.map((method) => (
                  <option key={method.value} value={method.value}>
                    {method.label}
                  </option>
                ))}
              </Select>
              <FieldError message={fieldErrors.paymentMethod} />
            </div>
          </div>
          {paymentTooHigh ? (
            <p className="mt-2 text-xs text-amber-800">
              Payment is more than the final amount of {formatMyr(finalSen ?? 0)}.
            </p>
          ) : null}

          <div className="mt-3" id="receipt-section">
            <Label htmlFor="receipt">Receipt Photo (optional, photo or PDF)</Label>
            <input
              ref={receiptInputRef}
              id="receipt"
              type="file"
              accept="image/jpeg,image/png,image/webp,application/pdf"
              className="sr-only"
              onChange={(e) => {
                void handleReceipt(e.target.files?.[0] ?? null);
                e.target.value = "";
              }}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={receiptPending || pending || Boolean(existingReceipt)}
                onClick={() => receiptInputRef.current?.click()}
              >
                {existingReceipt ? "Receipt attached" : "Add receipt"}
              </Button>
              {receipt || existingReceipt ? (
                <span className="break-all text-xs text-slate-600">
                  {receipt?.fileName ?? existingReceipt?.file_name} —{" "}
                  {receipt ? UPLOAD_STATUS_TEXT[receipt.status].toLowerCase() : "attached"}
                </span>
              ) : null}
              {existingReceipt || receipt?.status === "done" ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={removingReceipt || pending}
                  onClick={() => void removeReceipt(existingReceipt?.id ?? receipt?.id ?? "")}
                >
                  {removingReceipt ? "Removing…" : "Remove receipt"}
                </Button>
              ) : null}
              {receiptFailed ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => setReceipt(null)}
                >
                  Dismiss failed upload
                </Button>
              ) : null}
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Stored privately, separate from the job photos.
              {paymentSen === null && (existingReceipt || receipt?.status === "done")
                ? " A receipt is only saved with a payment amount. Enter the amount, or remove the receipt."
                : ""}
            </p>
            {receiptFailed && paymentSen === null ? (
              <p className="mt-2 text-xs text-amber-800" role="status">
                Receipt upload failed. You can still complete this job without a payment or
                receipt, or retry the upload.
              </p>
            ) : null}
            <FieldError message={fieldErrors.receipt} />
          </div>
        </fieldset>

        {confirmNoEvidence && evidenceCount === 0 ? (
          <div ref={noEvidenceRef}>
            <Alert tone="warning">
              No evidence is attached. You can still submit, but the manager will see a
              &quot;no photos&quot; alert. Press the button again to confirm.
            </Alert>
          </div>
        ) : null}
        {error ? <Alert tone="error">{error}</Alert> : null}

        <div className="sticky bottom-20 z-10 rounded-lg border border-slate-200 bg-white p-3 shadow-md md:bottom-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="flex items-baseline justify-between gap-3 text-sm sm:block">
              <span className="text-slate-500">Final Amount</span>{" "}
              <span className="font-semibold tabular-nums text-slate-900">
                {finalSen === null ? "—" : formatMyr(finalSen)}
              </span>
            </p>
            <Button
              type="submit"
              disabled={pending || pendingCount > 0 || receiptPending || finalTooHigh}
              className="w-full sm:w-auto"
            >
              {pending
                ? "Saving…"
                : confirmNoEvidence && evidenceCount === 0
                  ? "Confirm Job Done without evidence"
                  : "Mark Job Done"}
            </Button>
          </div>
          {finalTooHigh ? (
            <p role="alert" className="mt-1 text-xs text-red-700">
              Quoted price plus extra charges is above the allowed maximum.
            </p>
          ) : pendingCount > 0 || receiptPending ? (
            <p className="mt-1 text-xs text-slate-600" role="status">
              Waiting for uploads to finish before the job can be saved.
            </p>
          ) : null}
        </div>
      </form>
    </Card>
  );
}

function DoneItem({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs uppercase text-slate-500">{label}</dt>
      <dd className={strong ? "font-semibold text-slate-900" : "break-words font-medium text-slate-900"}>{value}</dd>
    </div>
  );
}
