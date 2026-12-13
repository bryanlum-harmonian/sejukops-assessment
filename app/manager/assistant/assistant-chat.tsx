"use client";

import { useEffect, useRef, useState } from "react";
import { Alert, Button, Card } from "@/components/ui/primitives";
import { formatMyr } from "@/lib/domain/money";
import { formatMalaysiaDate, formatMalaysiaDateTime } from "@/lib/domain/dates";

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  result?: AiResult;
  error?: boolean;
}

interface AiResult {
  /** "system_override": the model named a technician the question does not mention, so its reading was not used. */
  mode: "ai" | "system_fallback" | "system_override" | "error";
  intent: string;
  answer: string;
  /** "ai_checked" when the model reworded a short answer and the checks passed. */
  wording?: "system" | "ai_checked";
  data: Record<string, unknown>;
  period: { label: string; start: string; endExclusive: string; timezone: string };
  scope: { label: string };
  source: string;
}

const EXAMPLES = [
  "What jobs did technician Ali complete last week?",
  "Which technician completed the most jobs this week?",
  "How many jobs were completed today?",
  "Which technician might be overloaded this week?",
  "What is the total completed job value this week?",
];

/** "7 Dec 2026 – 13 Dec 2026" for a half-open UTC range, or one date for a single day. */
function malaysiaDateSpan(startIso: string, endExclusiveIso: string): string {
  const first = formatMalaysiaDate(startIso);
  const last = formatMalaysiaDate(new Date(Date.parse(endExclusiveIso) - 1).toISOString());
  return first === last ? first : `${first} – ${last}`;
}

function modeText(result: AiResult): string {
  if (result.intent === "clarification" || result.intent === "unsupported") {
    return "Checked by the system: nothing was queried";
  }
  if (result.wording === "ai_checked") return "AI wrote this answer from system records (checked)";
  if (result.mode === "ai") return "AI understood the question · answer built from system records";
  if (result.mode === "system_override") return "System query (AI reading not used)";
  return "System query (AI unavailable)";
}

function jobsText(count: number): string {
  return count === 1 ? "1 job" : `${count} jobs`;
}

export function AssistantChat({ aiConfigured }: { aiConfigured: boolean }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState("");
  const [period, setPeriod] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Keep the newest question and answer in view.
  useEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
  }, [messages, loading]);

  async function ask(text: string) {
    const trimmed = text.trim();
    if (!trimmed || loading) return;
    setMessages((prev) => [...prev, { id: crypto.randomUUID(), role: "user", content: trimmed }]);
    setQuestion("");
    setLoading(true);
    const controller = new AbortController();
    abortRef.current = controller;
    const timeout = setTimeout(() => controller.abort(), 20_000);

    try {
      const response = await fetch("/api/ai/query", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: trimmed,
          context: period ? { period } : undefined,
        }),
        signal: controller.signal,
      });
      const body = (await response.json()) as AiResult | { error?: { message?: string } };
      if (!response.ok || !("answer" in body)) {
        setMessages((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            role: "assistant",
            content:
              ("error" in body && body.error?.message) ||
              "The system records are unavailable right now. No data was returned.",
            error: true,
          },
        ]);
        return;
      }
      setMessages((prev) => [
        ...prev,
        { id: crypto.randomUUID(), role: "assistant", content: body.answer, result: body },
      ]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: "assistant",
          content: "The request timed out or failed. No data was returned. Please retry.",
          error: true,
        },
      ]);
    } finally {
      clearTimeout(timeout);
      setLoading(false);
      abortRef.current = null;
    }
  }

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-3">
      <div className="min-w-0 lg:col-span-2">
        <Card className="flex h-[70vh] max-h-[760px] min-h-[420px] w-full min-w-0 flex-col overflow-hidden">
          <div
            ref={scrollRef}
            className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1"
            aria-live="polite"
          >
            {messages.length === 0 ? (
              <div className="py-8 text-center">
                <p className="font-medium text-slate-700">Ask about completed jobs and workload</p>
                <p className="mt-1 text-sm text-slate-500">
                  Answers come from the system&apos;s service records. The AI reads your question
                  and may reword a short answer, but it never queries the database, and a reworded
                  answer is shown only if it matches the records.
                </p>
              </div>
            ) : (
              messages.map((message) => (
                <div key={message.id} className={message.role === "user" ? "text-right" : "text-left"}>
                  <div
                    className={`inline-block max-w-[92%] rounded-lg px-4 py-3 text-left text-sm ${
                      message.role === "user"
                        ? "bg-blue-700 text-white"
                        : message.error
                          ? "border border-red-200 bg-red-50 text-red-800"
                          : "border border-slate-200 bg-slate-50 text-slate-800"
                    }`}
                  >
                    <p className="whitespace-pre-wrap">{message.content}</p>
                    {message.result ? <ResultBlock result={message.result} /> : null}
                  </div>
                </div>
              ))
            )}
            {loading ? (
              <p className="text-sm text-slate-500" role="status">
                Querying system records…
              </p>
            ) : null}
          </div>

          <form
            className="mt-4 shrink-0 border-t border-slate-200 pt-4"
            onSubmit={(event) => {
              event.preventDefault();
              void ask(question);
            }}
          >
            <label htmlFor="ai-question" className="sr-only">
              Ask an operations question
            </label>
            <div className="flex min-w-0 gap-2">
              <input
                id="ai-question"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                maxLength={500}
                placeholder="e.g. How many jobs were completed today?"
                className="min-h-11 min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-3 py-2 text-base sm:text-sm"
              />
              <Button type="submit" className="shrink-0" disabled={loading || !question.trim()}>
                {loading ? "Asking…" : "Ask"}
              </Button>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <label htmlFor="ai-period" className="text-xs text-slate-500">
                If the question names no period, use
              </label>
              <select
                id="ai-period"
                value={period}
                onChange={(e) => setPeriod(e.target.value)}
                className="min-h-9 rounded-md border border-slate-300 bg-white px-2 text-xs"
              >
                <option value="">This week (default)</option>
                <option value="today">Today</option>
                <option value="this_week">This week</option>
                <option value="last_week">Last week</option>
              </select>
              <Button type="button" variant="ghost" onClick={() => setMessages([])}>
                Clear chat
              </Button>
            </div>
          </form>
        </Card>
      </div>

      <div className="min-w-0 space-y-4">
        <Card>
          <h2 className="text-sm font-semibold text-slate-900">Status</h2>
          <div className="mt-2">
            {aiConfigured ? (
              <Alert tone="info">
                Bedrock is configured: AI reads each question and may reword a short answer. Every
                number and name comes from the system records and is checked, and each answer says
                how it was produced.
              </Alert>
            ) : (
              <Alert tone="warning">
                <strong>System query mode.</strong> No AI model is configured here, so a rule-based
                parser reads the question, and each answer says so.
              </Alert>
            )}
          </div>
        </Card>
        <Card>
          <h2 className="text-sm font-semibold text-slate-900">Try these questions</h2>
          <ul className="mt-2 space-y-2">
            {EXAMPLES.map((example) => (
              <li key={example}>
                <button
                  type="button"
                  onClick={() => void ask(example)}
                  className="min-h-11 w-full rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-100"
                >
                  {example}
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-slate-500">
            Periods: today, this week (Monday to Sunday), last week, or dates written like
            &quot;from 2026-12-01 to 2026-12-07&quot; (up to 90 days). All times are Malaysia time.
            Technician names must match an active technician in your branches. Customer contact
            details, notes and files are never sent to the AI.
          </p>
        </Card>
      </div>
    </div>
  );
}

function ResultBlock({ result }: { result: AiResult }) {
  const jobs = Array.isArray(result.data.jobs)
    ? (result.data.jobs as Array<{
        orderNo: string;
        serviceType: string;
        technicianName: string;
        completedAt: string;
        finalAmountSen: number;
      }>)
    : [];
  const rows = Array.isArray(result.data.rows)
    ? (result.data.rows as Array<{
        technicianName: string;
        jobsCompleted: number;
        totalAmountSen: number;
      }>)
    : [];
  const workloadRows =
    result.intent === "workload_insight" && Array.isArray(result.data.rows)
      ? (result.data.rows as Array<{
          technician_id: string;
          technician_name: string;
          active_jobs: number;
          scheduled_jobs: number;
          completed_jobs: number;
          potential_overload: boolean;
        }>)
      : [];
  const workload =
    result.intent === "workload_insight"
      ? (result.data as {
          sampleSize?: number;
          teamMeanActive?: number;
          teamAverageCompleted?: number | null;
          thresholdMultiplier?: number;
          minActiveJobs?: number;
        })
      : null;
  const minJobs = Number(workload?.minActiveJobs ?? 3);
  const multiplier = Number(workload?.thresholdMultiplier ?? 1.5);
  const averageCompleted = workload?.teamAverageCompleted ?? null;

  return (
    <div className="mt-3 border-t border-slate-200 pt-3 text-xs text-slate-600">
      <p>
        <strong>Mode:</strong> {modeText(result)}
      </p>
      {result.period.start ? (
        <p>
          <strong>Branches:</strong> {result.scope.label} · <strong>Period:</strong>{" "}
          {result.period.label} ({malaysiaDateSpan(result.period.start, result.period.endExclusive)},
          Malaysia time)
        </p>
      ) : null}
      <p>
        <strong>Source:</strong> {result.source}
      </p>
      {jobs.length > 0 ? (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[420px] text-left">
            <thead>
              <tr className="border-b border-slate-200">
                <th className="py-1 pr-2">Order No</th>
                <th className="py-1 pr-2">Service Type</th>
                <th className="py-1 pr-2">Completed</th>
                <th className="py-1 text-right">Final Amount</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((job) => (
                <tr key={job.orderNo} className="border-b border-slate-100">
                  <td className="py-1 pr-2 font-medium text-slate-700">{job.orderNo}</td>
                  <td className="py-1 pr-2">{job.serviceType}</td>
                  <td className="py-1 pr-2">{formatMalaysiaDateTime(job.completedAt)}</td>
                  <td className="py-1 text-right">{formatMyr(job.finalAmountSen)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {Boolean(result.data.truncated) ? (
            <p className="mt-1">
              Showing the first {String(result.data.shown)} of {String(result.data.count)} jobs.
            </p>
          ) : null}
        </div>
      ) : null}
      {rows.length > 0 && result.intent !== "workload_insight" ? (
        <ul className="mt-2 space-y-1">
          {rows.map((row) => (
            <li key={row.technicianName}>
              {row.technicianName}: {jobsText(Number(row.jobsCompleted))}, {formatMyr(row.totalAmountSen)}
            </li>
          ))}
        </ul>
      ) : null}
      {workload ? (
        <div className="mt-2">
          <p>
            <strong>Workload rule:</strong> a technician stands out with at least {minJobs} jobs and
            more than {multiplier}× the team average, either for jobs completed in the period or for
            active jobs (assigned or in progress) right now. Team size:{" "}
            {jobsText(Number(workload.sampleSize ?? 0)).replace("job", "technician")}. A job can be
            both active and scheduled, so do not add those columns. This is for manager review, not a
            performance judgment.
          </p>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[480px] text-left">
              <thead>
                <tr className="border-b border-slate-200">
                  <th className="py-1 pr-2">Technician</th>
                  <th className="py-1 pr-2 text-right">Active now</th>
                  <th className="py-1 pr-2 text-right">Scheduled in period</th>
                  <th className="py-1 pr-2 text-right">Completed in period</th>
                  <th className="py-1">Signal</th>
                </tr>
              </thead>
              <tbody>
                {workloadRows.map((row) => (
                  <tr key={row.technician_id} className="border-b border-slate-100">
                    <td className="py-1 pr-2 font-medium text-slate-700">{row.technician_name}</td>
                    <td className="py-1 pr-2 text-right tabular-nums">{row.active_jobs}</td>
                    <td className="py-1 pr-2 text-right tabular-nums">{row.scheduled_jobs}</td>
                    <td className="py-1 pr-2 text-right tabular-nums">{row.completed_jobs}</td>
                    <td className="py-1">
                      {[
                        averageCompleted !== null &&
                        row.completed_jobs >= minJobs &&
                        row.completed_jobs > multiplier * averageCompleted
                          ? "many completed"
                          : null,
                        row.potential_overload ? "many active" : null,
                      ]
                        .filter(Boolean)
                        .join(", ") || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  );
}
