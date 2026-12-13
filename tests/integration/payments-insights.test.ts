import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  cleanupOrders,
  cleanupSyntheticUsers,
  createSyntheticOrder,
  DEMO_EMAILS,
  DEMO_PASSWORD,
  isIntegrationConfigured,
  serviceClient,
  signInAs,
} from "./helpers";
import { resolveDateRange } from "@/lib/domain/dates";

const enabled = isIntegrationConfigured();
const orderIds: string[] = [];
const uploadedPaths: string[] = [];

function generatedPath(orderId: string, extension = "png") {
  return `orders/${orderId}/${crypto.randomUUID()}.${extension}`;
}

async function uploadTestObject(
  client: SupabaseClient,
  orderId: string,
  contentType = "image/png"
) {
  const objectPath = generatedPath(orderId);
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const { error } = await client.storage
    .from("job-evidence")
    .upload(objectPath, new Blob([bytes], { type: contentType }), {
      contentType,
      upsert: false,
    });
  expect(error).toBeNull();
  uploadedPaths.push(objectPath);
  return { objectPath, bytes };
}

async function createInProgressOrder(
  admin: SupabaseClient,
  ali: SupabaseClient,
  aliId: string,
  customerName: string,
  quotedSen = 12000
) {
  const order = await createSyntheticOrder({
    admin,
    customerName,
    quotedSen,
    technicianId: aliId,
  });
  orderIds.push(order.id);
  const { data: started, error } = await ali.rpc("start_order", {
    p_order_id: order.id,
    p_expected_version: order.version,
  });
  expect(error).toBeNull();
  return { order, started };
}

describe.skipIf(!enabled)(
  "optional payment, daily metrics and workload insight (T20/T21)",
  () => {
    let admin: SupabaseClient;
    let manager: SupabaseClient;
    let ali: SupabaseClient;
    let john: SupabaseClient;
    let service: SupabaseClient;
    let aliId: string;
    let johnId: string;

    beforeAll(async () => {
      service = serviceClient();
      // Recover from an interrupted prior run before signing in. The prefixes
      // are test-only and never match the focused demo accounts.
      await cleanupSyntheticUsers(service, ["e2e-technician-", "e2e-manager-"]);
      admin = await signInAs(DEMO_EMAILS.admin);
      manager = await signInAs(DEMO_EMAILS.manager);
      ali = await signInAs(DEMO_EMAILS.ali);
      john = await signInAs(DEMO_EMAILS.john);
      const { data: profiles } = await admin
        .from("profiles")
        .select("id, display_name")
        .in("display_name", ["Ali", "John"]);
      aliId = profiles?.find((p) => p.display_name === "Ali")?.id ?? "";
      johnId = profiles?.find((p) => p.display_name === "John")?.id ?? "";
      expect(aliId).toBeTruthy();
      expect(johnId).toBeTruthy();
    });

    afterAll(async () => {
      if (uploadedPaths.length > 0) {
        await service.storage.from("job-evidence").remove(uploadedPaths);
      }
      if (service) {
        await cleanupOrders(service, orderIds);
        await cleanupSyntheticUsers(service, ["e2e-technician-", "e2e-manager-"]);
      }
    });

    it("completes with a payment and receipt in one transaction", async () => {
      const { order, started } = await createInProgressOrder(
        admin,
        ali,
        aliId,
        "Payment Customer",
        20000
      );
      const { objectPath, bytes: receiptBytes } = await uploadTestObject(ali, order.id);
      const { data: attachment, error: registerError } = await ali.rpc("register_attachment", {
        p_order_id: order.id,
        p_object_path: objectPath,
        p_file_name: "receipt-test.png",
        p_mime_type: "image/png",
        p_size_bytes: receiptBytes.length,
        p_purpose: "receipt",
      });
      expect(registerError).toBeNull();

      const { data: completion, error } = await ali.rpc("complete_order_with_payment", {
        p_order_id: order.id,
        p_expected_version: started.version,
        p_work_done: "Completed with payment.",
        p_extra_charges_sen: 500,
        p_remarks: null,
        p_payment_amount_sen: 20500,
        p_payment_method: "bank_transfer",
        p_receipt_attachment_id: attachment.id,
      });
      expect(error).toBeNull();
      expect(completion.final_amount_sen).toBe(20500);

      const { data: payment } = await ali
        .from("payments")
        .select("amount_sen, method, receipt_attachment_id, recorded_by")
        .eq("order_id", order.id)
        .single();
      expect(payment).toMatchObject({
        amount_sen: 20500,
        method: "bank_transfer",
        receipt_attachment_id: attachment.id,
        recorded_by: aliId,
      });
      const { data: events } = await ali
        .from("order_events")
        .select("event_type, event_seq")
        .eq("order_id", order.id)
        .order("created_at", { ascending: true })
        .order("event_seq", { ascending: true });
      expect(events?.map((event) => event.event_type)).toContain("payment_recorded");
      const eventTypes = events?.map((event) => event.event_type) ?? [];
      expect(eventTypes.indexOf("job_done")).toBeLessThan(
        eventTypes.indexOf("payment_recorded")
      );
      expect(events?.every((event) => typeof event.event_seq === "number")).toBe(true);
      const { data: signed } = await ali.storage
        .from("job-evidence")
        .createSignedUrl(objectPath, 60);
      expect(signed?.signedUrl).toBeTruthy();
    });

    it("limits an all-branches technician to explicitly assigned jobs", async () => {
      const tempEmail = `e2e-technician-${crypto.randomUUID()}@sejukops.demo`;
      let tempUserId = "";
      let tempTechnician: SupabaseClient | null = null;
      try {
        const created = await service.auth.admin.createUser({
          email: tempEmail,
          password: DEMO_PASSWORD,
          email_confirm: true,
        });
        expect(created.error).toBeNull();
        tempUserId = created.data.user?.id ?? "";
        expect(tempUserId).toBeTruthy();
        const { data: adminBranches, error: adminBranchesError } = await admin.rpc(
          "list_scoped_branches"
        );
        expect(adminBranchesError).toBeNull();
        expect(
          adminBranches?.find((branch: { code: string }) => branch.code === "JHB")?.name
        ).toBe("Johor Bahru");
        const { error: profileError } = await service.from("profiles").upsert({
          id: tempUserId,
          display_name: "Temporary All Branch Technician",
          role: "technician",
          branch_id: null,
          all_branches: true,
          active: true,
        });
        expect(profileError).toBeNull();
        tempTechnician = await signInAs(tempEmail);

        const ownOrder = await createSyntheticOrder({
          admin,
          customerName: "Temporary Technician Own Job",
        });
        orderIds.push(ownOrder.id);
        const aliOrder = await createSyntheticOrder({
          admin,
          customerName: "Temporary Technician Denied Job",
          technicianId: aliId,
        });
        orderIds.push(aliOrder.id);
        // Simulate a mis-provisioned assignment even though the normal
        // create/assign RPCs reject all-branches technicians.
        const { error: forceAssignError } = await service
          .from("orders")
          .update({
            assigned_technician_id: tempUserId,
            status: "assigned",
            version: ownOrder.version + 1,
          })
          .eq("id", ownOrder.id);
        expect(forceAssignError).toBeNull();

        const { data: visibleOrders } = await tempTechnician
          .from("orders")
          .select("id")
          .in("id", [ownOrder.id, aliOrder.id]);
        expect(visibleOrders?.map((order) => order.id)).toEqual([ownOrder.id]);

        const { data: hiddenOrder } = await tempTechnician
          .from("orders")
          .select("id")
          .eq("id", aliOrder.id);
        expect(hiddenOrder).toHaveLength(0);

        // Child reads and private storage paths must follow the same rule.
        const { data: aliCompletion } = await service
          .from("service_completions")
          .insert({
            order_id: aliOrder.id,
            technician_id: aliId,
            work_done: "Other technician completion",
            extra_charges_sen: 0,
            final_amount_sen: 12000,
          })
          .select("id")
          .single();
        expect(aliCompletion?.id).toBeTruthy();
        const { data: hiddenCompletions } = await tempTechnician
          .from("service_completions")
          .select("id")
          .eq("id", aliCompletion!.id);
        expect(hiddenCompletions).toHaveLength(0);
        const { data: hiddenPayment } = await tempTechnician
          .from("payments")
          .select("id")
          .eq("order_id", aliOrder.id);
        expect(hiddenPayment).toHaveLength(0);
        const { data: hiddenAttachment } = await tempTechnician
          .from("job_attachments")
          .select("id")
          .eq("order_id", aliOrder.id);
        expect(hiddenAttachment).toHaveLength(0);
        const { data: signed, error: signedError } = await tempTechnician.storage
          .from("job-evidence")
          .createSignedUrl(`orders/${aliOrder.id}/missing.png`, 60);
        expect(signedError !== null || !signed?.signedUrl).toBe(true);
      } finally {
        if (tempTechnician) await tempTechnician.auth.signOut().catch(() => null);
        if (tempUserId) await service.auth.admin.deleteUser(tempUserId);
      }
    });

    it("rolls back completion when payment validation fails", async () => {
      const { order, started } = await createInProgressOrder(
        admin,
        ali,
        aliId,
        "Rollback Customer",
        10000
      );
      const { error } = await ali.rpc("complete_order_with_payment", {
        p_order_id: order.id,
        p_expected_version: started.version,
        p_work_done: "Should not persist.",
        p_extra_charges_sen: 0,
        p_remarks: null,
        p_payment_amount_sen: 10001,
        p_payment_method: "cash",
        p_receipt_attachment_id: null,
      });
      expect(error?.message).toMatch(/cannot exceed/i);
      const { data: reloaded } = await admin
        .from("orders")
        .select("status")
        .eq("id", order.id)
        .single();
      expect(reloaded?.status).toBe("in_progress");
      const { count } = await admin
        .from("service_completions")
        .select("id", { count: "exact", head: true })
        .eq("order_id", order.id);
      expect(count).toBe(0);
    });

    it("rejects method/receipt without amount and cross-job or wrong-purpose receipts", async () => {
      const { order, started } = await createInProgressOrder(
        admin,
        ali,
        aliId,
        "Invalid Payment Customer"
      );
      const base = {
        p_order_id: order.id,
        p_expected_version: started.version,
        p_work_done: "Invalid payment attempts.",
        p_extra_charges_sen: 0,
        p_remarks: null,
      };
      const { error: noAmount } = await ali.rpc("complete_order_with_payment", {
        ...base,
        p_payment_amount_sen: null,
        p_payment_method: "cash",
        p_receipt_attachment_id: null,
      });
      expect(noAmount?.message).toMatch(/amount/i);
      const { error: zero } = await ali.rpc("complete_order_with_payment", {
        ...base,
        p_payment_amount_sen: 0,
        p_payment_method: "cash",
        p_receipt_attachment_id: null,
      });
      expect(zero?.message).toMatch(/greater than zero/i);
      const { error: badMethod } = await ali.rpc("complete_order_with_payment", {
        ...base,
        p_payment_amount_sen: 100,
        p_payment_method: "crypto",
        p_receipt_attachment_id: null,
      });
      expect(badMethod?.message).toMatch(/method/i);

      const other = await createInProgressOrder(
        admin,
        ali,
        aliId,
        "Other Receipt Customer"
      );
      const { objectPath: path, bytes } = await uploadTestObject(ali, other.order.id);
      const { data: foreignReceipt, error: registerError } = await ali.rpc(
        "register_attachment",
        {
          p_order_id: other.order.id,
          p_object_path: path,
          p_file_name: "receipt.png",
          p_mime_type: "image/png",
          p_size_bytes: bytes.length,
          p_purpose: "receipt",
        }
      );
      expect(registerError).toBeNull();
      const { error: wrongOrder } = await ali.rpc("complete_order_with_payment", {
        ...base,
        p_payment_amount_sen: 100,
        p_payment_method: "cash",
        p_receipt_attachment_id: foreignReceipt.id,
      });
      expect(wrongOrder?.message).toMatch(/belong/i);

      const { objectPath: evidencePath, bytes: evidenceBytes } =
        await uploadTestObject(ali, order.id);
      const { data: evidence, error: evidenceRegisterError } = await ali.rpc(
        "register_attachment",
        {
          p_order_id: order.id,
          p_object_path: evidencePath,
          p_file_name: "evidence.png",
          p_mime_type: "image/png",
          p_size_bytes: evidenceBytes.length,
          p_purpose: "evidence",
        }
      );
      expect(evidenceRegisterError).toBeNull();
      const { error: wrongPurpose } = await ali.rpc("complete_order_with_payment", {
        ...base,
        p_payment_amount_sen: 100,
        p_payment_method: "cash",
        p_receipt_attachment_id: evidence.id,
      });
      expect(wrongPurpose?.message).toMatch(/belong/i);
      const { data: stillInProgress } = await admin
        .from("orders")
        .select("status")
        .eq("id", order.id)
        .single();
      expect(stillInProgress?.status).toBe("in_progress");
    });

    it("enforces SQL money bounds and rolls back oversized completion", async () => {
      const { order, started } = await createInProgressOrder(
        admin,
        ali,
        aliId,
        "Money Bound Customer"
      );
      const { error } = await ali.rpc("complete_order_with_payment", {
        p_order_id: order.id,
        p_expected_version: started.version,
        p_work_done: "Oversized values must not persist.",
        p_extra_charges_sen: 1_000_000_001,
        p_remarks: null,
        p_payment_amount_sen: 1_000_000_001,
        p_payment_method: "cash",
        p_receipt_attachment_id: null,
      });
      expect(error?.message).toMatch(/maximum/i);
      const { data: reloaded } = await admin
        .from("orders")
        .select("status")
        .eq("id", order.id)
        .single();
      expect(reloaded?.status).toBe("in_progress");
      const { count } = await admin
        .from("service_completions")
        .select("id", { count: "exact", head: true })
        .eq("order_id", order.id);
      expect(count).toBe(0);
    });

    it("returns clean SQL validation errors for oversized extras/final amounts", async () => {
      const { order, started } = await createInProgressOrder(
        admin,
        ali,
        aliId,
        "Oversized Extra Customer"
      );
      const oversizedExtra = await ali.rpc("complete_order_with_payment", {
        p_order_id: order.id,
        p_expected_version: started.version,
        p_work_done: "Oversized extra must not persist.",
        p_extra_charges_sen: 1_000_000_001,
        p_remarks: null,
        p_payment_amount_sen: null,
        p_payment_method: null,
        p_receipt_attachment_id: null,
      });
      expect(oversizedExtra.error?.message).toMatch(/extra charges exceeds the allowed maximum/i);
      expect(oversizedExtra.error?.message).not.toMatch(/constraint/i);

      const oversizedFinal = await ali.rpc("complete_order_with_payment", {
        p_order_id: order.id,
        p_expected_version: started.version,
        p_work_done: "Oversized final must not persist.",
        p_extra_charges_sen: 999_999_999,
        p_remarks: null,
        p_payment_amount_sen: null,
        p_payment_method: null,
        p_receipt_attachment_id: null,
      });
      expect(oversizedFinal.error?.message).toMatch(/final amount exceeds the allowed maximum/i);
      expect(oversizedFinal.error?.message).not.toMatch(/constraint/i);

      const { data: reloaded } = await admin
        .from("orders")
        .select("status")
        .eq("id", order.id)
        .single();
      expect(reloaded?.status).toBe("in_progress");
      const { count } = await admin
        .from("service_completions")
        .select("id", { count: "exact", head: true })
        .eq("order_id", order.id);
      expect(count).toBe(0);
    });

    it("rejects attachment metadata that does not match the private object", async () => {
      const { order } = await createInProgressOrder(
        admin,
        ali,
        aliId,
        "Attachment Integrity Customer"
      );
      const { objectPath, bytes } = await uploadTestObject(ali, order.id);
      const { error: wrongSize } = await ali.rpc("register_attachment", {
        p_order_id: order.id,
        p_object_path: objectPath,
        p_file_name: "wrong-size.png",
        p_mime_type: "image/png",
        p_size_bytes: bytes.length + 1,
        p_purpose: "evidence",
      });
      expect(wrongSize?.message).toMatch(/does not match/i);
      const { error: missingObject } = await ali.rpc("register_attachment", {
        p_order_id: order.id,
        p_object_path: generatedPath(order.id),
        p_file_name: "missing.png",
        p_mime_type: "image/png",
        p_size_bytes: 4,
        p_purpose: "evidence",
      });
      expect(missingObject?.message).toMatch(/does not match/i);
      const { error: badPath } = await ali.rpc("register_attachment", {
        p_order_id: order.id,
        p_object_path: `orders/${order.id}/not-generated.png`,
        p_file_name: "bad.png",
        p_mime_type: "image/png",
        p_size_bytes: bytes.length,
        p_purpose: "evidence",
      });
      expect(badPath?.message).toMatch(/path/i);
    });

    it("enforces one payment per order and direct-write denial", async () => {
      const { order, started } = await createInProgressOrder(
        admin,
        ali,
        aliId,
        "One Payment Customer"
      );
      const base = {
        p_order_id: order.id,
        p_expected_version: started.version,
        p_work_done: "One payment only.",
        p_extra_charges_sen: 0,
        p_remarks: null,
        p_payment_amount_sen: 12000,
        p_payment_method: "cash",
        p_receipt_attachment_id: null,
      };
      const { error: first } = await ali.rpc("complete_order_with_payment", base);
      expect(first).toBeNull();
      const { error: duplicate } = await ali.rpc("complete_order_with_payment", base);
      expect(duplicate).not.toBeNull();
      const { error: directInsert } = await ali.from("payments").insert({
        order_id: order.id,
        amount_sen: 1,
        method: "cash",
        recorded_by: aliId,
      });
      expect(directInsert).not.toBeNull();
      const { count } = await admin
        .from("payments")
        .select("id", { count: "exact", head: true })
        .eq("order_id", order.id);
      expect(count).toBe(1);
    });

    it("scopes temporary branch managers to their own branch and receipts", async () => {
      const tempEmail = `e2e-manager-${crypto.randomUUID()}@sejukops.demo`;
      const tempPassword = DEMO_PASSWORD;
      let tempUserId = "";
      let tempManager: SupabaseClient | null = null;
      const localOrderIds: string[] = [];
      try {
        const { data: shaBranch } = await admin
          .from("branches")
          .select("id")
          .eq("code", "SHA")
          .single();
        const { data: penBranch } = await admin
          .from("branches")
          .select("id")
          .eq("code", "PEN")
          .single();
        expect(shaBranch?.id).toBeTruthy();
        expect(penBranch?.id).toBeTruthy();

        const { data: balaProfile } = await admin
          .from("profiles")
          .select("id")
          .eq("display_name", "Bala")
          .single();
        const balaId = balaProfile?.id ?? "";
        expect(balaId).toBeTruthy();
        const bala = await signInAs(DEMO_EMAILS.bala);

        const createdManager = await service.auth.admin.createUser({
          email: tempEmail,
          password: tempPassword,
          email_confirm: true,
        });
        expect(createdManager.error).toBeNull();
        tempUserId = createdManager.data.user?.id ?? "";
        expect(tempUserId).toBeTruthy();
        const { error: profileError } = await service.from("profiles").upsert({
          id: tempUserId,
          display_name: "Temporary SHA Manager",
          role: "manager",
          branch_id: shaBranch!.id,
          all_branches: false,
          active: true,
        });
        expect(profileError).toBeNull();
        tempManager = await signInAs(tempEmail);
        const { data: scopedBranches, error: scopedBranchesError } = await tempManager.rpc(
          "list_scoped_branches"
        );
        expect(scopedBranchesError).toBeNull();
        expect(scopedBranches?.map((branch: { code: string }) => branch.code)).toEqual(["SHA"]);

        const shaOrder = await createInProgressOrder(
          admin,
          ali,
          aliId,
          "Scoped Receipt Customer"
        );
        localOrderIds.push(shaOrder.order.id);
        const shaUpload = await uploadTestObject(ali, shaOrder.order.id);
        const { data: shaAttachment, error: shaRegisterError } = await ali.rpc(
          "register_attachment",
          {
            p_order_id: shaOrder.order.id,
            p_object_path: shaUpload.objectPath,
            p_file_name: "sha-receipt.png",
            p_mime_type: "image/png",
            p_size_bytes: shaUpload.bytes.length,
            p_purpose: "receipt",
          }
        );
        expect(shaRegisterError).toBeNull();
        const { error: shaCompletionError } = await ali.rpc("complete_order_with_payment", {
          p_order_id: shaOrder.order.id,
          p_expected_version: shaOrder.started.version,
          p_work_done: "Scoped paid job.",
          p_extra_charges_sen: 0,
          p_remarks: null,
          p_payment_amount_sen: 12000,
          p_payment_method: "cash",
          p_receipt_attachment_id: shaAttachment.id,
        });
        expect(shaCompletionError).toBeNull();

        const { data: visibleShaOrders } = await tempManager
          .from("orders")
          .select("id")
          .eq("id", shaOrder.order.id);
        expect(visibleShaOrders).toHaveLength(1);
        const { data: visiblePayments } = await tempManager
          .from("payments")
          .select("amount_sen, receipt_attachment_id")
          .eq("order_id", shaOrder.order.id);
        expect(visiblePayments).toEqual([
          { amount_sen: 12000, receipt_attachment_id: shaAttachment.id },
        ]);
        const { data: signedSha, error: signedShaError } = await tempManager.storage
          .from("job-evidence")
          .createSignedUrl(shaUpload.objectPath, 60);
        expect(signedShaError).toBeNull();
        expect(signedSha?.signedUrl).toBeTruthy();

        const penOrder = await createSyntheticOrder({
          admin,
          customerName: "Cross Branch Private Customer",
          quotedSen: 12000,
          technicianId: balaId,
          branchId: penBranch!.id,
        });
        orderIds.push(penOrder.id);
        localOrderIds.push(penOrder.id);
        const { data: penStarted, error: penStartError } = await bala.rpc("start_order", {
          p_order_id: penOrder.id,
          p_expected_version: penOrder.version,
        });
        expect(penStartError).toBeNull();
        const penUpload = await uploadTestObject(bala, penOrder.id);
        const { data: penAttachment, error: penRegisterError } = await bala.rpc(
          "register_attachment",
          {
            p_order_id: penOrder.id,
            p_object_path: penUpload.objectPath,
            p_file_name: "pen-receipt.png",
            p_mime_type: "image/png",
            p_size_bytes: penUpload.bytes.length,
            p_purpose: "receipt",
          }
        );
        expect(penRegisterError).toBeNull();
        const { error: penCompletionError } = await bala.rpc("complete_order_with_payment", {
          p_order_id: penOrder.id,
          p_expected_version: penStarted.version,
          p_work_done: "Cross-branch paid job.",
          p_extra_charges_sen: 0,
          p_remarks: null,
          p_payment_amount_sen: 12000,
          p_payment_method: "bank_transfer",
          p_receipt_attachment_id: penAttachment.id,
        });
        expect(penCompletionError).toBeNull();

        const { data: hiddenOrders } = await tempManager
          .from("orders")
          .select("id")
          .eq("id", penOrder.id);
        expect(hiddenOrders).toHaveLength(0);
        const { data: hiddenAttachments } = await tempManager
          .from("job_attachments")
          .select("id")
          .eq("id", penAttachment.id);
        expect(hiddenAttachments).toHaveLength(0);
        const { data: hiddenPayments } = await tempManager
          .from("payments")
          .select("id")
          .eq("order_id", penOrder.id);
        expect(hiddenPayments).toHaveLength(0);
        const { data: hiddenSigned, error: hiddenSignError } = await tempManager.storage
          .from("job-evidence")
          .createSignedUrl(penUpload.objectPath, 60);
        expect(hiddenSignError !== null || !hiddenSigned?.signedUrl).toBe(true);

        const thisWeek = resolveDateRange("this_week");
        const { data: scopedWorkload, error: workloadError } = await tempManager.rpc(
          "ai_workload_insight",
          {
            p_start: thisWeek.startUtc,
            p_end: thisWeek.endExclusiveUtc,
            p_branch_id: null,
            p_limit: 50,
          }
        );
        expect(workloadError).toBeNull();
        const workloadNames = scopedWorkload.map(
          (row: { technician_name: string }) => row.technician_name
        );
        expect(workloadNames).toContain("Ali");
        expect(workloadNames).not.toContain("Bala");
        const { data: forbiddenWorkload } = await tempManager.rpc("ai_workload_insight", {
          p_start: thisWeek.startUtc,
          p_end: thisWeek.endExclusiveUtc,
          p_branch_id: penBranch!.id,
        });
        expect(forbiddenWorkload).toBeNull();
        const { data: forbiddenDaily } = await tempManager.rpc("metric_daily_completions", {
          p_start: thisWeek.startUtc,
          p_end: thisWeek.endExclusiveUtc,
          p_branch_id: penBranch!.id,
        });
        expect(forbiddenDaily).toBeNull();
      } finally {
        if (localOrderIds.length > 0) {
          await cleanupOrders(service, localOrderIds);
        }
        if (tempManager) {
          await tempManager.auth.signOut().catch(() => null);
        }
        if (tempUserId) {
          await service.auth.admin.deleteUser(tempUserId);
        }
      }
    });

    it("returns zero-filled Malaysia daily aggregates and workload only to managers", async () => {
      const thisWeek = resolveDateRange("this_week");
      const { data: daily, error } = await manager.rpc("metric_daily_completions", {
        p_start: thisWeek.startUtc,
        p_end: thisWeek.endExclusiveUtc,
        p_branch_id: null,
      });
      expect(error).toBeNull();
      expect(daily).toHaveLength(7);
      expect(
        daily.reduce(
          (sum: number, row: { jobs_completed: number }) =>
            sum + Number(row.jobs_completed),
          0
        )
      ).toBeGreaterThanOrEqual(1);
      expect(daily.every((row: { day: string }) => typeof row.day === "string")).toBe(true);
      const { data: aliDaily } = await ali.rpc("metric_daily_completions", {
        p_start: thisWeek.startUtc,
        p_end: thisWeek.endExclusiveUtc,
        p_branch_id: null,
      });
      expect(aliDaily).toBeNull();
      const { data: overRange } = await manager.rpc("metric_daily_completions", {
        p_start: "2026-01-01T00:00:00.000Z",
        p_end: "2026-06-01T00:00:00.000Z",
        p_branch_id: null,
      });
      expect(overRange).toBeNull();
      const { data: invalidRange } = await manager.rpc("metric_daily_completions", {
        p_start: thisWeek.endExclusiveUtc,
        p_end: thisWeek.startUtc,
        p_branch_id: null,
      });
      expect(invalidRange).toBeNull();

      const { data: workload, error: workloadError } = await manager.rpc(
        "ai_workload_insight",
        {
          p_start: thisWeek.startUtc,
          p_end: thisWeek.endExclusiveUtc,
          p_branch_id: null,
        }
      );
      expect(workloadError).toBeNull();
      expect(workload.length).toBeGreaterThan(0);
      const count = Number(workload[0].technician_count);
      const mean = Number(workload[0].team_mean_active);
      expect(count).toBe(workload.length);
      for (const row of workload) {
        expect(Number(row.technician_count)).toBe(count);
        expect(Number(row.team_mean_active)).toBe(mean);
        expect(row.potential_overload).toBe(
          Number(row.active_jobs) >= Number(row.min_active_jobs) &&
            Number(row.active_jobs) > Number(row.threshold_multiplier) * mean
        );
        expect(Object.keys(row)).not.toContain("customer_name");
      }
      const { data: limitedWorkload, error: limitError } = await manager.rpc(
        "ai_workload_insight",
        {
          p_start: thisWeek.startUtc,
          p_end: thisWeek.endExclusiveUtc,
          p_branch_id: null,
          p_limit: 2,
        }
      );
      expect(limitError).toBeNull();
      expect(limitedWorkload.length).toBeLessThanOrEqual(2);
      const { data: invalidLimit } = await manager.rpc("ai_workload_insight", {
        p_start: thisWeek.startUtc,
        p_end: thisWeek.endExclusiveUtc,
        p_branch_id: null,
        p_limit: 51,
      });
      expect(invalidLimit).toBeNull();
      const { data: adminWorkload } = await admin.rpc("ai_workload_insight", {
        p_start: thisWeek.startUtc,
        p_end: thisWeek.endExclusiveUtc,
        p_branch_id: null,
      });
      expect(adminWorkload).toBeNull();
      const { data: johnWorkload } = await john.rpc("ai_workload_insight", {
        p_start: thisWeek.startUtc,
        p_end: thisWeek.endExclusiveUtc,
        p_branch_id: null,
      });
      expect(johnWorkload).toBeNull();
    });
  }
);