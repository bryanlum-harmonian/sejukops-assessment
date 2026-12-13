"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { markNotificationReadAction } from "@/lib/actions/orders";
import { Alert, Button } from "@/components/ui/primitives";

export function MarkReadButton({ notificationId }: { notificationId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        variant="ghost"
        disabled={pending}
        onClick={() => {
          setError(null);
          startTransition(async () => {
            const result = await markNotificationReadAction({ notificationId });
            if (result.ok) router.refresh();
            else setError(result.error?.message ?? "Could not mark the alert read.");
          });
        }}
      >
        {pending ? "Saving…" : "Mark read"}
      </Button>
      {error ? <Alert tone="error">{error}</Alert> : null}
    </div>
  );
}
