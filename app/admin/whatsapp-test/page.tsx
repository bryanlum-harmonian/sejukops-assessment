import { requireRolePage } from "@/lib/auth/guard";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { queryRows } from "@/lib/data/rpc";
import type { WhatsappTestSessionRow } from "@/lib/notifications/whatsapp-test";
import { Card, PageHeader } from "@/components/ui/primitives";
import { isWhatsappServiceReplyConfigured } from "@/lib/notifications/meta-whatsapp";
import { WhatsappTestPanel } from "./whatsapp-test-panel";

export const dynamic = "force-dynamic";

export default async function WhatsappTestPage() {
  await requireRolePage("admin");
  let sessions: WhatsappTestSessionRow[] = [];
  let loadError: string | null = null;
  try {
    const supabase = await createSupabaseServerClient();
    const expired = await supabase.rpc("expire_whatsapp_test_sessions" as never);
    if (expired.error) throw expired.error;
    sessions = await queryRows<WhatsappTestSessionRow[]>(
      supabase
        .from("whatsapp_test_sessions")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(10)
    );
  } catch {
    loadError =
      "WhatsApp test sessions could not be loaded. The migration may not be applied yet.";
  }

  return (
    <div>
      <PageHeader
        eyebrow="Admin Portal"
        title="WhatsApp service-reply test"
        description="Test a one-time WhatsApp reply to an approved sender who messages the configured business number first."
      />
      {!isWhatsappServiceReplyConfigured() ? (
        <Card className="mb-4 border-amber-200 bg-amber-50">
          <p className="text-sm text-amber-900">
            Service replies are switched off on this deployment, so no reply will be sent. This
            optional test is hidden from the menu unless it is enabled.
          </p>
        </Card>
      ) : null}
      <Card className="mb-4">
        <h2 className="text-base font-semibold text-slate-900">How the test works</h2>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-slate-700">
          <li>Create a short-lived, single-use code below.</li>
          <li>From the approved interviewer WhatsApp account, message the SejukOps business number with exactly <code>SEJUK YOURCODE</code>.</li>
          <li>The verified sender receives one free-form service reply. No order, review, payment, or Job Done notification is changed.</li>
          <li>Accepted only means Meta returned a message ID. Delivery state appears only when a signed delivery webhook arrives.</li>
        </ol>
      </Card>
      {loadError ? (
        <Card className="mb-4 border-amber-200 bg-amber-50">
          <p className="text-sm text-amber-900">{loadError}</p>
        </Card>
      ) : null}
      <WhatsappTestPanel
        initialSessions={sessions.map((row) => ({
          id: row.id,
          code: row.code,
          status: row.status,
          senderWaId: row.sender_wa_id,
          senderUserId: row.sender_user_id,
          inboundProviderTimestamp: row.inbound_provider_timestamp,
          receivedAt: row.received_at,
          replyStatus: row.reply_status,
          replyProviderMessageId: row.reply_provider_message_id,
          replyError: row.reply_error_title,
          repliedAt: row.replied_at,
          providerTimestamp: row.provider_timestamp,
          createdAt: row.created_at,
          expiresAt: row.expires_at,
        }))}
      />
    </div>
  );
}
