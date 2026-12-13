"use client";

import { useState, useTransition } from "react";
import { loginAction } from "@/lib/actions/auth";
import { Alert, Button, Input, Label } from "@/components/ui/primitives";
import { isStaleDeploymentError } from "@/lib/client/errors";

// Synthetic demo users created by the seed script. Choosing one fills the email only.
const DEMO_ACCOUNTS = [
  { label: "Admin", email: "admin@sejukops.demo" },
  { label: "Manager", email: "manager@sejukops.demo" },
  { label: "Technician Ali", email: "ali@sejukops.demo" },
  { label: "Technician John", email: "john@sejukops.demo" },
  { label: "Technician Bala", email: "bala@sejukops.demo" },
  { label: "Technician Yusoff", email: "yusoff@sejukops.demo" },
] as const;

export function LoginForm({ next = "" }: { next?: string }) {
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [staleDeployment, setStaleDeployment] = useState(false);
  const [pending, startTransition] = useTransition();

  return (
    <form
      className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
      action={(formData) => {
        setError(null);
        setStaleDeployment(false);
        startTransition(async () => {
          try {
            const result = await loginAction(formData);
            if (result && !result.ok) setError(result.error ?? "Sign in failed.");
          } catch (cause) {
            if (isStaleDeploymentError(cause)) {
              setStaleDeployment(true);
              return;
            }
            throw cause;
          }
        });
      }}
    >
      <input type="hidden" name="next" value={next} />
      <div className="space-y-4">
        <div>
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="username"
            required
            placeholder="you@example.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="password">Password</Label>
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
        </div>
        {staleDeployment ? (
          <Alert tone="error">
            The app was updated in another deployment. Reload this page, then sign in again.
          </Alert>
        ) : null}
        {error ? <Alert tone="error">{error}</Alert> : null}
        {staleDeployment ? (
          <Button type="button" className="w-full" onClick={() => window.location.reload()}>
            Reload page
          </Button>
        ) : (
          <Button type="submit" disabled={pending} className="w-full">
            {pending ? "Signing in…" : "Sign in"}
          </Button>
        )}
      </div>
      <fieldset className="mt-5 border-t border-slate-200 pt-4">
        <legend className="text-xs font-medium text-slate-600">Demo accounts (fills the email)</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {DEMO_ACCOUNTS.map((account) => (
            <button
              key={account.email}
              type="button"
              onClick={() => {
                setEmail(account.email);
                document.getElementById("password")?.focus();
              }}
              aria-pressed={email === account.email}
              className={`min-h-9 rounded-full border px-3 text-xs ${
                email === account.email
                  ? "border-blue-600 bg-blue-50 font-medium text-blue-800"
                  : "border-slate-300 text-slate-700 hover:bg-slate-50"
              }`}
            >
              {account.label}
            </button>
          ))}
        </div>
        <p className="mt-3 text-xs text-slate-500">
          All six accounts share one password, sent with the submission. There is no sign-up page;
          accounts and roles come from the seed script.
        </p>
      </fieldset>
    </form>
  );
}