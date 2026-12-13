"use client";

import { useState, useTransition } from "react";
import { acknowledgeFlagAction } from "@/lib/actions/orders";
import { Button } from "@/components/ui/primitives";

export function AcknowledgeFlagButton({ flagId, orderId }: { flagId: string; orderId: string }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        variant="secondary"
        disabled={pending}
        onClick={() => {
          setError(null);
          startTransition(async () => {
            try {
              const result = await acknowledgeFlagAction({ flagId, orderId });
              if (!result.ok) setError(result.error?.message ?? "Could not acknowledge this alert.");
            } catch {
              setError("Connection problem. The alert was not acknowledged; try again.");
            }
          });
        }}
      >
        {pending ? "Saving…" : "Acknowledge"}
      </Button>
      {error ? (
        <p role="alert" className="max-w-56 text-right text-xs text-red-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}
