"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { closeOrderAction, reviewOrderAction } from "@/lib/actions/orders";
import type { OrderStatus } from "@/lib/domain/types";
import {
  Alert,
  Button,
  Card,
  Label,
  Textarea,
} from "@/components/ui/primitives";

export function ReviewActions({
  orderId,
  version,
  status,
  existingReviewNotes,
}: {
  orderId: string;
  version: number;
  status: OrderStatus;
  existingReviewNotes: string | null;
}) {
  const router = useRouter();
  const [notes, setNotes] = useState(existingReviewNotes ?? "");
  const [error, setError] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [pending, startTransition] = useTransition();

  return (
    <Card>
      <h3 className="text-sm font-semibold text-slate-900">Manager decision</h3>
      {status === "job_done" ? (
        <div className="mt-3 space-y-3">
          <div>
            <Label htmlFor="review-notes">Review notes (optional)</Label>
            <Textarea id="review-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          {error ? <Alert tone="error">{error}</Alert> : null}
          <Button
            className="w-full"
            disabled={pending}
            onClick={() => {
              setError(null);
              startTransition(async () => {
                let result: Awaited<ReturnType<typeof reviewOrderAction>>;
                try {
                  result = await reviewOrderAction({
                    orderId,
                    expectedVersion: version,
                    reviewNotes: notes || null,
                  });
                } catch {
                  setError("Connection problem. The review was not confirmed; reload to check, then try again.");
                  return;
                }
                if (result.ok) router.refresh();
                else setError(result.error?.message ?? "Review failed.");
              });
            }}
          >
            {pending ? "Saving…" : "Approve review"}
          </Button>
        </div>
      ) : status === "reviewed" ? (
        <div className="mt-3 space-y-3">
          <p className="text-sm text-slate-600">
            Reviewed{existingReviewNotes ? `: ${existingReviewNotes}` : "."}
          </p>
          {confirmClose ? (
            <Alert tone="warning">
              Closing is final. The order remains in audit history and completed metrics.
            </Alert>
          ) : null}
          {error ? <Alert tone="error">{error}</Alert> : null}
          <Button
            className="w-full"
            variant={confirmClose ? "danger" : "primary"}
            disabled={pending}
            onClick={() => {
              if (!confirmClose) {
                setConfirmClose(true);
                return;
              }
              setError(null);
              startTransition(async () => {
                let result: Awaited<ReturnType<typeof closeOrderAction>>;
                try {
                  result = await closeOrderAction({ orderId, expectedVersion: version });
                } catch {
                  setError("Connection problem. The close was not confirmed; reload to check, then try again.");
                  return;
                }
                if (result.ok) router.refresh();
                else setError(result.error?.message ?? "Close failed.");
              });
            }}
          >
            {pending ? "Saving…" : confirmClose ? "Confirm close" : "Close order"}
          </Button>
          {confirmClose && !pending ? (
            <Button className="w-full" variant="secondary" onClick={() => setConfirmClose(false)}>
              Cancel
            </Button>
          ) : null}
        </div>
      ) : (
        <p className="mt-2 text-sm text-slate-600">
          {status === "closed"
            ? "This order is closed. Completion history is preserved."
            : "This order is not ready for manager review."}
        </p>
      )}
    </Card>
  );
}