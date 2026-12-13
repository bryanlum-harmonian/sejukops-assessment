"use client";

import { useState } from "react";
import { Alert, Button, Card } from "@/components/ui/primitives";
import type { SupervisorAssessmentView } from "@/lib/ai/supervisor-data";
import { formatMalaysiaDateTime } from "@/lib/domain/dates";
import { flagTitle } from "@/lib/domain/flags";

export function SupervisorAssessmentCard({
  orderId,
  initial,
  canGenerate,
  hasFlags,
}: {
  orderId: string;
  initial: SupervisorAssessmentView | null;
  canGenerate: boolean;
  hasFlags: boolean;
}) {
  const [assessment, setAssessment] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function generate() {
    setPending(true);
    setError(null);
    try {
      const response = await fetch("/api/ai/supervisor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId }),
      });
      const body = await response.json();
      if (!response.ok) {
        setError(body?.error?.message ?? "AI assessment could not be generated.");
        return;
      }
      setAssessment(body.assessment as SupervisorAssessmentView);
    } catch {
      setError("AI assessment could not be generated. The rule-based alerts above still apply.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-slate-900">AI Workflow Supervisor</h3>
          <p className="mt-1 text-xs text-slate-500">
            {hasFlags
              ? "Runs when you ask, for managers only. It explains the alerts and suggests what to check. It cannot approve, reject or close a job; the rule-based alerts stay the source of truth."
              : "Two fixed rules check every completed job. When they raise an alert, you can ask AI to explain it here."}
          </p>
        </div>
        {canGenerate ? (
          <Button variant="secondary" onClick={generate} disabled={pending}>
            {pending ? "Generating…" : assessment ? "Refresh AI review" : "Generate AI review"}
          </Button>
        ) : null}
      </div>

      {!assessment ? (
        <p className="mt-3 text-sm text-slate-600">
          {!hasFlags
            ? "Neither rule raised an alert for this job."
            : canGenerate
              ? "No AI review yet for this evidence. Press Generate AI review."
              : "No AI review was generated for this job."}
        </p>
      ) : (
        <div className="mt-4 space-y-3">
          <div>
            <p className="text-sm font-medium text-slate-800">
              {assessment.mode === "ai"
                ? `AI assessment · ${assessment.source}`
                : "System rules (AI unavailable)"}
            </p>
            {!assessment.current ? (
              <p className="mt-1 text-xs text-amber-700">
                This saved assessment used earlier evidence. Refresh to assess the current alerts.
              </p>
            ) : null}
            <p className="mt-1 text-sm text-slate-700">{assessment.summary}</p>
          </div>
          {assessment.explanations.length > 0 ? (
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                What each alert means
              </p>
              <ul className="mt-1 space-y-1 text-sm text-slate-700">
                {assessment.explanations.map((item) => (
                  <li key={item.code}>
                    <span className="font-medium">{flagTitle(item.code)}: </span>
                    {item.text}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {assessment.reviewChecks.length > 0 ? (
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Suggested checks
              </p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-slate-700">
                {assessment.reviewChecks.map((check) => (
                  <li key={check.code}>{check.text}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="text-xs text-slate-500">
            Saved {formatMalaysiaDateTime(assessment.createdAt)}
            {assessment.modelId ? ` · ${assessment.modelId}` : ""} · tied to this evidence
          </p>
        </div>
      )}
      {error ? (
        <div className="mt-3">
          <Alert tone="error">{error}</Alert>
        </div>
      ) : null}
    </Card>
  );
}