"use client";

import { useEffect, useState, useTransition } from "react";
import { Alert, Button, Card, StatusBadge } from "@/components/ui/primitives";

interface SessionView {
  id: string;
  code: string;
  status: string;
  senderWaId: string | null;
  senderUserId: string | null;
  inboundProviderTimestamp: string | null;
  receivedAt: string | null;
  replyStatus: string | null;
  replyProviderMessageId: string | null;
  replyError: string | null;
  repliedAt: string | null;
  providerTimestamp: string | null;
  createdAt: string;
  expiresAt: string;
}

const STATUS_LABELS: Record<string, string> = {
  waiting: "Waiting for inbound message",
  received: "Verified inbound message",
  sending: "Sending reply",
  accepted: "Accepted by Meta",
  sent: "Sent",
  delivered: "Delivered",
  read: "Read",
  failed: "Failed",
  unknown: "Outcome unknown",
  unsupported: "Reply blocked",
  expired: "Expired",
};

function formatDate(value: string | null): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-MY", {
    dateStyle: "medium",
    timeStyle: "medium",
    timeZone: "Asia/Kuala_Lumpur",
  }).format(new Date(value));
}

export function WhatsappTestPanel({ initialSessions }: { initialSessions: SessionView[] }) {
  const [sessions, setSessions] = useState(initialSessions);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  async function refresh() {
    const response = await fetch("/api/whatsapp/test-session", { cache: "no-store" });
    if (!response.ok) return;
    const body = (await response.json()) as { sessions: SessionView[] };
    setSessions(body.sessions);
  }

  useEffect(() => {
    const timer = window.setInterval(() => {
      void refresh().catch(() => undefined);
    }, 5000);
    return () => window.clearInterval(timer);
  }, []);

  function createSession() {
    setError(null);
    startTransition(async () => {
      const response = await fetch("/api/whatsapp/test-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const body = (await response.json().catch(() => null)) as
        | { session: SessionView; error?: { message?: string } }
        | null;
      if (!response.ok || !body?.session) {
        setError(body?.error?.message ?? "Could not create a WhatsApp test.");
        return;
      }
      setSessions((current) => [body.session, ...current].slice(0, 10));
    });
  }

  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Create a single-use test code</h2>
            <p className="mt-1 text-sm text-slate-600">
              Codes expire after 15 minutes. Only the approved interviewer sender can receive a reply.
            </p>
          </div>
          <Button onClick={createSession} disabled={pending}>
            {pending ? "Creating…" : "Create test code"}
          </Button>
        </div>
        {error ? <div className="mt-3"><Alert tone="error">{error}</Alert></div> : null}
      </Card>

      {sessions.length === 0 ? (
        <Card>
          <p className="text-sm text-slate-600">No test sessions yet.</p>
        </Card>
      ) : (
        sessions.map((session) => (
          <Card key={session.id}>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <p className="text-sm text-slate-600">Message this exact text</p>
                <p className="mt-1 font-mono text-lg font-semibold tracking-wide text-slate-950">
                  SEJUK {session.code}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Session expires {formatDate(session.expiresAt)}
                </p>
              </div>
              <StatusBadge
                status={session.status}
                label={STATUS_LABELS[session.status] ?? session.status}
              />
            </div>

            <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
              <Detail label="Verified sender" value={session.senderWaId ? `+${session.senderWaId}` : "Not received"} />
              <Detail label="Meta user ID" value={session.senderUserId ?? "—"} />
              <Detail label="Inbound provider time" value={formatDate(session.inboundProviderTimestamp)} />
              <Detail label="Received by SejukOps" value={formatDate(session.receivedAt)} />
              <Detail label="Reply status" value={session.replyStatus ?? "—"} />
              <Detail label="Reply provider time" value={formatDate(session.providerTimestamp)} />
            </dl>
            {session.replyProviderMessageId ? (
              <p className="mt-3 break-all text-xs text-slate-500">
                Provider message ID: {session.replyProviderMessageId}
              </p>
            ) : null}
            {session.replyError ? (
              <div className="mt-3"><Alert tone="error">{session.replyError}</Alert></div>
            ) : null}
            {session.status === "accepted" ? (
              <p className="mt-3 text-sm text-slate-600">
                Meta accepted the reply. This is not delivery proof; the state will update only after a signed webhook.
              </p>
            ) : null}
            {session.status === "unknown" ? (
              <p className="mt-3 text-sm text-amber-800">
                The provider outcome is uncertain. Do not retry blindly; check Meta or delivery status first.
              </p>
            ) : null}
          </Card>
        ))
      )}
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs font-medium text-slate-500">{label}</dt>
      <dd className="mt-0.5 break-words text-slate-800">{value}</dd>
    </div>
  );
}