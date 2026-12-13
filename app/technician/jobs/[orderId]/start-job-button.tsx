"use client";

import { useState, useTransition } from "react";
import { startOrderAction } from "@/lib/actions/orders";
import { Alert, Button } from "@/components/ui/primitives";

export function StartJobButton({ orderId, version }: { orderId: string; version: number }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <div>
      {error ? <div className="mb-3"><Alert tone="error">{error}</Alert></div> : null}
      <Button
        className="w-full sm:w-auto"
        disabled={pending}
        onClick={() => {
          setError(null);
          startTransition(async () => {
            let result: Awaited<ReturnType<typeof startOrderAction>>;
            try {
              result = await startOrderAction({ orderId, expectedVersion: version });
            } catch {
              setError("Connection problem. Check your connection and press Start job again.");
              return;
            }
            if (result.ok) {
              // Reload after the action commits so the page cannot keep a stale
              // pre-action RSC tree while the button remains pending.
              window.location.reload();
            } else {
              setError(result.error?.message ?? "Could not start the job.");
            }
          });
        }}
      >
        {pending ? "Starting…" : "Start job"}
      </Button>
    </div>
  );
}