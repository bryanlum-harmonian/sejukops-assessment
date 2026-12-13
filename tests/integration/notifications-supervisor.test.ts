import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  cleanupOrders,
  createSyntheticOrder,
  DEMO_EMAILS,
  DEMO_PASSWORD,
  isIntegrationConfigured,
  serviceClient,
  signInAs,
} from "./helpers";
import {
  buildSupervisorEvidence,
  getLatestSupervisorAssessment,
} from "@/lib/ai/supervisor-data";
import {
  buildSupervisorEvidenceHash,
  SUPERVISOR_PROMPT_VERSION,
} from "@/lib/ai/supervisor";

const enabled = isIntegrationConfigured();
const orderIds: string[] = [];
const providerMessageIds: string[] = [];

describe.skipIf(!enabled)("WhatsApp delivery and supervisor assessment persistence", () => {
  let admin: SupabaseClient;
  let manager: SupabaseClient;
  let ali: SupabaseClient;
  let service: SupabaseClient;
  let aliId: string;

  beforeAll(async () => {
    admin = await signInAs(DEMO_EMAILS.admin);
    manager = await signInAs(DEMO_EMAILS.manager);
    ali = await signInAs(DEMO_EMAILS.ali);
    service = serviceClient();
    const { data: profile } = await admin
      .from("profiles")
      .select("id")
      .eq("display_name", "Ali")
      .single();
    aliId = profile!.id;
  });

  afterAll(async () => {
    if (service && providerMessageIds.length > 0) {
      await service
        .from("whatsapp_webhook_events")
        .delete()
        .in("provider_message_id", providerMessageIds);
    }
    if (service) await cleanupOrders(service, orderIds);
  });

  async function completeForSupervisor(customerName: string) {
    const order = await createSyntheticOrder({
      admin,
      customerName,
      technicianId: aliId,
    });
    orderIds.push(order.id);
    const { data: started } = await ali.rpc("start_order", {
      p_order_id: order.id,
      p_expected_version: order.version,
    });
    const { error: completionError } = await ali.rpc("complete_order", {
      p_order_id: order.id,
      p_expected_version: started.version,
      p_work_done: "Completed without evidence for supervisor test.",
      p_extra_charges_sen: 10_000,
      p_remarks: null,
    });
    expect(completionError).toBeNull();
    const [completion, flags, attachments] = await Promise.all([
      manager.from("service_completions").select("*").eq("order_id", order.id).single(),
      manager.from("review_flags").select("*").eq("order_id", order.id),
      manager.from("job_attachments").select("*").eq("order_id", order.id),
    ]);
    const evidence = buildSupervisorEvidence({
      order,
      completion: completion.data!,
      flags: flags.data ?? [],
      attachments: attachments.data ?? [],
    });
    return { order, evidence };
  }

  it("persists manager-readable, evidence-hashed assessments through service role only", async () => {
    const { order, evidence } = await completeForSupervisor("AI Assessment Customer");
    expect(evidence.flags.map((flag) => flag.code).sort()).toEqual([
      "NO_PHOTO",
      "PRICE_VARIANCE",
    ]);
    const evidenceHash = buildSupervisorEvidenceHash(evidence);
    const payload = {
      p_order_id: order.id,
      p_evidence_hash: evidenceHash,
      p_prompt_version: SUPERVISOR_PROMPT_VERSION,
      p_mode: "ai",
      p_source: "Amazon Bedrock",
      p_model_id: "test-model",
      p_summary: "Two deterministic review signals require manager checks.",
      p_explanations: [
        { code: "NO_PHOTO", text: "No image evidence is listed." },
        { code: "PRICE_VARIANCE", text: "The final amount exceeds the quote." },
      ],
      p_review_checks: [
        {
          code: "VERIFY_EXTRA_CHARGES",
          text: "Compare the final amount with the quote and review the documented extra-charge reason.",
        },
        {
          code: "CHECK_IMAGE_EVIDENCE",
          text: "Check the evidence list for image files; video and PDF files do not count as photos.",
        },
        {
          code: "CONFIRM_COMPLETION_DETAILS",
          text: "Confirm the persisted completion details before approving the review.",
        },
      ],
    };

    // Neither manager nor admin can forge or directly write an assessment.
    for (const client of [manager, admin]) {
      const forged = await client.rpc(
        "save_supervisor_assessment_service" as never,
        { ...payload, p_requested_by: aliId } as never
      );
      expect(forged.error).not.toBeNull();
    }
    const { data: saved, error: saveError } = await service.rpc(
      "save_supervisor_assessment_service" as never,
      {
        ...payload,
        p_requested_by: (
          await manager.from("profiles").select("id").eq("display_name", "Demo Manager").single()
        ).data!.id,
      } as never
    );
    expect(saveError).toBeNull();
    expect(saved).toMatchObject({ evidence_hash: evidenceHash, mode: "ai" });

    const current = await getLatestSupervisorAssessment(manager, order.id, evidence);
    expect(current).toMatchObject({ current: true, mode: "ai" });
    expect(current?.reviewChecks.map((check) => check.code)).toEqual([
      "VERIFY_EXTRA_CHARGES",
      "CHECK_IMAGE_EVIDENCE",
      "CONFIRM_COMPLETION_DETAILS",
    ]);

    const stale = await getLatestSupervisorAssessment(manager, order.id, {
      ...evidence,
      finalSen: 23_000,
      extraSen: 11_000,
    });
    expect(stale?.current).toBe(false);

    const technicianRead = await ali
      .from("supervisor_assessments")
      .select("*")
      .eq("order_id", order.id);
    expect(technicianRead.data).toEqual([]);

    const flags = await manager.from("review_flags").select("rule_code,state").eq("order_id", order.id);
    expect(flags.data?.map((flag) => flag.rule_code).sort()).toEqual([
      "NO_PHOTO",
      "PRICE_VARIANCE",
    ]);
  });

  it("enforces admin-only delivery claims, idempotency and monotonic concurrent webhooks", async () => {
    const order = await createSyntheticOrder({
      admin,
      customerName: "WhatsApp Delivery Customer",
      technicianId: aliId,
    });
    orderIds.push(order.id);
    const { data: notification } = await admin
      .from("notifications")
      .select("id")
      .eq("order_id", order.id)
      .eq("type", "technician_assigned")
      .single();
    const notificationId = notification!.id;
    const attempt = crypto.randomUUID();
    const providerMessageId = `wamid.test-${crypto.randomUUID()}`;
    providerMessageIds.push(providerMessageId);
    const assignmentEventId = (
      await admin
        .from("order_events")
        .select("id")
        .eq("order_id", order.id)
        .in("event_type", ["assigned", "reassigned"])
        .order("event_seq", { ascending: false })
        .limit(1)
        .single()
    ).data!.id;
    const idempotencyKey = `wa:assignment:${assignmentEventId}:${notificationId}:sejukops_assignment`;

    const claim = await admin.rpc(
      "claim_whatsapp_delivery" as never,
      {
        p_notification_id: notificationId,
        p_order_id: order.id,
        p_recipient_phone: "+60129990000",
        p_template_name: "sejukops_assignment",
        p_template_language: "en_US",
        p_message_text: "Assignment test",
        p_idempotency_key: idempotencyKey,
        p_attempt_id: attempt,
      } as never
    );
    expect(claim.error).toBeNull();
    expect(claim.data).toMatchObject({ status: "sending", send_token: attempt });

    const duplicateAttempt = crypto.randomUUID();
    const duplicate = await admin.rpc(
      "claim_whatsapp_delivery" as never,
      {
        p_notification_id: notificationId,
        p_order_id: order.id,
        p_recipient_phone: "+60129990000",
        p_template_name: "sejukops_assignment",
        p_template_language: "en_US",
        p_message_text: "Assignment test",
        p_idempotency_key: idempotencyKey,
        p_attempt_id: duplicateAttempt,
      } as never
    );
    expect(duplicate.data).toMatchObject({ id: claim.data.id, send_token: attempt, status: "sending" });

    const recorded = await admin.rpc(
      "record_whatsapp_delivery_result" as never,
      {
        p_delivery_id: claim.data.id,
        p_attempt_id: attempt,
        p_status: "accepted",
        p_provider_message_id: providerMessageId,
        p_error_code: null,
        p_error_title: null,
      } as never
    );
    expect(recorded.error).toBeNull();
    expect(recorded.data).toMatchObject({ status: "accepted" });

    // Managers can read non-sensitive delivery status, but never the private
    // technician destination persisted on the admin-only base table.
    const managerBase = await manager
      .from("whatsapp_deliveries")
      .select("*")
      .eq("order_id", order.id);
    expect(managerBase.error).toBeNull();
    expect(managerBase.data).toEqual([]);
    const safeProjection = await manager.rpc(
      "list_whatsapp_deliveries" as never,
      { p_order_id: order.id } as never
    );
    expect(safeProjection.error).toBeNull();
    const safeRow = (
      (safeProjection.data as Array<Record<string, unknown>> | null) ?? []
    ).find((row) => row.id === claim.data.id);
    expect(safeRow).toMatchObject({ status: "accepted" });
    expect(safeRow).not.toHaveProperty("recipient_phone");
    expect(safeRow).not.toHaveProperty("provider_error_title");
    const adminDestination = await admin
      .from("whatsapp_deliveries")
      .select("recipient_phone")
      .eq("id", claim.data.id)
      .single();
    expect(adminDestination.data?.recipient_phone).toBe("+60129990000");

    const wrongToken = await admin.rpc(
      "record_whatsapp_delivery_result" as never,
      {
        p_delivery_id: claim.data.id,
        p_attempt_id: duplicateAttempt,
        p_status: "failed",
        p_provider_message_id: null,
        p_error_code: "SHOULD_NOT_WRITE",
        p_error_title: "Should not write",
      } as never
    );
    expect(wrongToken.error?.message).toMatch(/no longer active/i);

    const directWebhook = await admin.rpc(
      "record_whatsapp_webhook" as never,
      {
        p_event_key: `${providerMessageId}:sent:1`,
        p_provider_message_id: providerMessageId,
        p_status: "sent",
        p_provider_timestamp: new Date().toISOString(),
        p_error_code: null,
        p_error_title: null,
      } as never
    );
    expect(directWebhook.error).not.toBeNull();

    // Concurrent callbacks must be serialized by the delivery row lock. The
    // strongest provider state must win even if callback arrival order differs.
    await Promise.all([
      service.rpc(
        "record_whatsapp_webhook" as never,
        {
          p_event_key: `${providerMessageId}:sent:1`,
          p_provider_message_id: providerMessageId,
          p_status: "sent",
          p_provider_timestamp: new Date(Date.now() - 3000).toISOString(),
          p_error_code: null,
          p_error_title: null,
        } as never
      ),
      service.rpc(
        "record_whatsapp_webhook" as never,
        {
          p_event_key: `${providerMessageId}:delivered:2`,
          p_provider_message_id: providerMessageId,
          p_status: "delivered",
          p_provider_timestamp: new Date(Date.now() - 2000).toISOString(),
          p_error_code: null,
          p_error_title: null,
        } as never
      ),
      service.rpc(
        "record_whatsapp_webhook" as never,
        {
          p_event_key: `${providerMessageId}:read:3`,
          p_provider_message_id: providerMessageId,
          p_status: "read",
          p_provider_timestamp: new Date(Date.now() - 1000).toISOString(),
          p_error_code: null,
          p_error_title: null,
        } as never
      ),
    ]);

    const delivered = await service.rpc(
      "record_whatsapp_webhook" as never,
      {
        p_event_key: `${providerMessageId}:delivered:4`,
        p_provider_message_id: providerMessageId,
        p_status: "delivered",
        p_provider_timestamp: new Date(Date.now() - 500).toISOString(),
        p_error_code: null,
        p_error_title: null,
      } as never
    );
    expect(delivered.error).toBeNull();

    const delivery = await admin
      .from("whatsapp_deliveries")
      .select("status,provider_message_id")
      .eq("id", claim.data.id)
      .single();
    expect(delivery.data?.status).toBe("read");
    expect(delivery.data?.provider_message_id).toBe(providerMessageId);

    const failedAttempt = crypto.randomUUID();
    const failedProviderId = `wamid.test-${crypto.randomUUID()}`;
    providerMessageIds.push(failedProviderId);
    const failedClaim = await admin.rpc(
      "claim_whatsapp_delivery" as never,
      {
        p_notification_id: notificationId,
        p_order_id: order.id,
        p_recipient_phone: "+60129990000",
        p_template_name: "sejukops_assignment",
        p_template_language: "en_US",
        p_message_text: "Failure test",
        p_idempotency_key: `${idempotencyKey}:failure`,
        p_attempt_id: failedAttempt,
      } as never
    );
    await admin.rpc(
      "record_whatsapp_delivery_result" as never,
      {
        p_delivery_id: failedClaim.data.id,
        p_attempt_id: failedAttempt,
        p_status: "accepted",
        p_provider_message_id: failedProviderId,
        p_error_code: null,
        p_error_title: null,
      } as never
    );
    await service.rpc(
      "record_whatsapp_webhook" as never,
      {
        p_event_key: `${failedProviderId}:sent:1`,
        p_provider_message_id: failedProviderId,
        p_status: "sent",
        p_provider_timestamp: new Date(Date.now() - 2000).toISOString(),
        p_error_code: null,
        p_error_title: null,
      } as never
    );
    await service.rpc(
      "record_whatsapp_webhook" as never,
      {
        p_event_key: `${failedProviderId}:failed:2`,
        p_provider_message_id: failedProviderId,
        p_status: "failed",
        p_provider_timestamp: new Date().toISOString(),
        p_error_code: "131000",
        p_error_title: "Late failure callback",
      } as never
    );
    const failedDelivery = await admin
      .from("whatsapp_deliveries")
      .select("status,provider_error_code")
      .eq("id", failedClaim.data.id)
      .single();
    expect(failedDelivery.data).toMatchObject({
      status: "failed",
      provider_error_code: "131000",
    });

    // Synthetic numbers are always rejected, even if an admin calls the RPC.
    const synthetic = await admin.rpc(
      "claim_whatsapp_delivery" as never,
      {
        p_notification_id: notificationId,
        p_order_id: order.id,
        p_recipient_phone: "+60120000001",
        p_template_name: "sejukops_assignment",
        p_template_language: "en_US",
        p_message_text: "Synthetic must never send",
        p_idempotency_key: `${idempotencyKey}:synthetic`,
        p_attempt_id: crypto.randomUUID(),
      } as never
    );
    expect(synthetic.error?.message).toMatch(/synthetic/i);

    const techClaim = await ali.rpc(
      "claim_whatsapp_delivery" as never,
      {
        p_notification_id: notificationId,
        p_order_id: order.id,
        p_recipient_phone: "+60129990000",
        p_template_name: "sejukops_assignment",
        p_template_language: "en_US",
        p_message_text: "Technician cannot send",
        p_idempotency_key: `${idempotencyKey}:technician`,
        p_attempt_id: crypto.randomUUID(),
      } as never
    );
    expect(techClaim.error?.message).toMatch(/role/i);
  });

  it("reconciles a webhook that arrives before the provider message ID is saved", async () => {
    const order = await createSyntheticOrder({
      admin,
      customerName: "WhatsApp Orphan Callback Customer",
      technicianId: aliId,
    });
    orderIds.push(order.id);
    const notificationId = (
      await admin
        .from("notifications")
        .select("id")
        .eq("order_id", order.id)
        .eq("type", "technician_assigned")
        .single()
    ).data!.id;
    const attempt = crypto.randomUUID();
    const providerMessageId = `wamid.test-${crypto.randomUUID()}`;
    providerMessageIds.push(providerMessageId);
    const claim = await admin.rpc(
      "claim_whatsapp_delivery" as never,
      {
        p_notification_id: notificationId,
        p_order_id: order.id,
        p_recipient_phone: "+60129990000",
        p_template_name: "sejukops_assignment",
        p_template_language: "en_US",
        p_message_text: "Early callback test",
        p_idempotency_key: `wa:orphan:${order.id}`,
        p_attempt_id: attempt,
      } as never
    );

    // No delivery has this provider ID yet, so the event is stored without a
    // delivery link. Saving the API result must reconcile it automatically.
    const early = await service.rpc(
      "record_whatsapp_webhook" as never,
      {
        p_event_key: `${providerMessageId}:delivered:1`,
        p_provider_message_id: providerMessageId,
        p_status: "delivered",
        p_provider_timestamp: new Date().toISOString(),
        p_error_code: null,
        p_error_title: null,
      } as never
    );
    expect(early.error).toBeNull();
    expect(early.data).toBeNull();
    const earlyReplay = await service.rpc(
      "record_whatsapp_webhook" as never,
      {
        p_event_key: `${providerMessageId}:delivered:1`,
        p_provider_message_id: providerMessageId,
        p_status: "delivered",
        p_provider_timestamp: new Date().toISOString(),
        p_error_code: null,
        p_error_title: null,
      } as never
    );
    expect(earlyReplay.error).toBeNull();
    expect(earlyReplay.data).toBeNull();

    await admin.rpc(
      "record_whatsapp_delivery_result" as never,
      {
        p_delivery_id: claim.data.id,
        p_attempt_id: attempt,
        p_status: "accepted",
        p_provider_message_id: providerMessageId,
        p_error_code: null,
        p_error_title: null,
      } as never
    );
    const delivery = await admin
      .from("whatsapp_deliveries")
      .select("status")
      .eq("id", claim.data.id)
      .single();
    expect(delivery.data?.status).toBe("delivered");
    const storedEvent = await service
      .from("whatsapp_webhook_events")
      .select("delivery_id")
      .eq("event_key", `${providerMessageId}:delivered:1`)
      .single();
    expect(storedEvent.data?.delivery_id).toBe(claim.data.id);
  });

  it("verifies webhook signatures and parses only status updates", async () => {
    const { createHmac } = await import("node:crypto");
    const { verifyWhatsappSignature, parseWhatsappStatusUpdates } = await import(
      "@/lib/notifications/meta-whatsapp"
    );
    const raw = JSON.stringify({
      entry: [{
        changes: [{
          value: {
            statuses: [{
              id: "wamid.signature-test",
              status: "read",
              timestamp: "1760000000",
            }],
            messages: [{ id: "ignored-inbound-message" }],
          },
        }],
      }],
    });
    const signature = `sha256=${createHmac("sha256", "test-secret").update(raw).digest("hex")}`;
    expect(
      verifyWhatsappSignature({ rawBody: raw, signatureHeader: signature, appSecret: "test-secret" })
    ).toBe(true);
    expect(
      verifyWhatsappSignature({ rawBody: `${raw} `, signatureHeader: signature, appSecret: "test-secret" })
    ).toBe(false);
    expect(parseWhatsappStatusUpdates(JSON.parse(raw))).toEqual([
      expect.objectContaining({
        providerMessageId: "wamid.signature-test",
        status: "read",
        eventKey: "wamid.signature-test:read:1760000000",
      }),
    ]);
  });
});

void DEMO_PASSWORD;