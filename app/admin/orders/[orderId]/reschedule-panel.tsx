"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { rescheduleOrderAction } from "@/lib/actions/orders";
import { malaysiaLocalInputToUtcIso, utcIsoToMalaysiaLocalInput } from "@/lib/domain/dates";
import { Alert, Button, Card, Label } from "@/components/ui/primitives";

export function ReschedulePanel({
  orderId,
  version,
  currentScheduledAt,
}: {
  orderId: string;
  version: number;
  currentScheduledAt: string | null;
}) {
  const router = useRouter();
  // The field is a Malaysia wall-clock value, not UTC and not the browser's zone.
  const [scheduledAt, setScheduledAt] = useState(
    currentScheduledAt ? utcIsoToMalaysiaLocalInput(currentScheduledAt) : ""
  );
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <Card>
      <h3 className="text-sm font-semibold text-slate-900">Postpone / reschedule</h3>
      <p className="mt-1 text-xs text-slate-500">
        Moves the appointment and records the reason in the timeline. The status does not change;
        each move counts under Postpone / Reschedule on the KPI Dashboard.
      </p>
      <div className="mt-3 space-y-3">
        <div>
          <Label htmlFor="reschedule-at">New appointment, Malaysia time</Label>
          <input
            id="reschedule-at"
            type="datetime-local"
            value={scheduledAt}
            onChange={(e) => setScheduledAt(e.target.value)}
            className="min-h-11 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
          />
        </div>
        <div>
          <Label htmlFor="reschedule-reason">Reason</Label>
          <textarea
            id="reschedule-reason"
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="min-h-20 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
          />
        </div>
        {error ? <Alert tone="error">{error}</Alert> : null}
        <Button
          variant="secondary"
          className="w-full"
          disabled={pending || !scheduledAt || !reason.trim()}
          onClick={() => {
            setError(null);
            const scheduledAtUtc = malaysiaLocalInputToUtcIso(scheduledAt);
            if (!scheduledAtUtc) {
              setError("Enter a valid date and time.");
              return;
            }
            startTransition(async () => {
              const result = await rescheduleOrderAction({
                orderId,
                expectedVersion: version,
                scheduledAt: scheduledAtUtc,
                reason,
              });
              if (result.ok) {
                setReason("");
                router.refresh();
              } else {
                setError(result.error?.message ?? "Reschedule failed.");
              }
            });
          }}
        >
          {pending ? "Saving…" : "Record reschedule"}
        </Button>
      </div>
    </Card>
  );
}
