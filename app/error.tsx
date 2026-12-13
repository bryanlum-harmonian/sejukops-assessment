"use client";

import Link from "next/link";
import { Button } from "@/components/ui/primitives";
import { isStaleDeploymentError } from "@/lib/client/errors";

export default function GlobalError({ error, reset }: { error: Error; reset: () => void }) {
  const staleDeployment = isStaleDeploymentError(error);

  return (
    <main className="flex min-h-[60vh] items-center justify-center p-6">
      <div className="max-w-md rounded-lg border border-red-200 bg-white p-6 text-center">
        <h1 className="text-lg font-semibold text-slate-900">
          {staleDeployment ? "The app was updated" : "Something went wrong"}
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          {staleDeployment
            ? "This page was loaded from an older version. Reload it, then continue."
            : "The page could not finish loading or saving. Try again, or go to your home page and check the latest status before repeating an action."}
        </p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <Button onClick={() => (staleDeployment ? window.location.reload() : reset())}>
            {staleDeployment ? "Reload page" : "Try again"}
          </Button>
          {staleDeployment ? null : (
            <Link href="/">
              <Button variant="secondary">Go to home page</Button>
            </Link>
          )}
        </div>
      </div>
    </main>
  );
}