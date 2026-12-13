import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  anonClient,
  cleanupOrders,
  createSyntheticOrder,
  DEMO_EMAILS,
  isIntegrationConfigured,
  registerEvidence,
  removeStorageObjects,
  serviceClient,
  signInAs,
  uploadEvidenceObject,
  type UploadedEvidence,
} from "./helpers";

/**
 * T07 against the real database and the real private bucket. The browser form also limits files, but
 * these rules have to hold when a request does not come from that form, including two requests racing
 * for the last free slot.
 */

const enabled = isIntegrationConfigured();
const orderIds: string[] = [];
const uploadedPaths: string[] = [];
const MAX_EVIDENCE_FILES = 6;

const ALLOWED_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "video/mp4",
  "video/webm",
  "application/pdf",
];

describe.skipIf(!enabled)("evidence limits, file rules and private access (T07)", () => {
  let admin: SupabaseClient;
  let manager: SupabaseClient;
  let ali: SupabaseClient;
  let john: SupabaseClient;
  let service: SupabaseClient;
  let aliId: string;

  beforeAll(async () => {
    admin = await signInAs(DEMO_EMAILS.admin);
    manager = await signInAs(DEMO_EMAILS.manager);
    ali = await signInAs(DEMO_EMAILS.ali);
    john = await signInAs(DEMO_EMAILS.john);
    service = serviceClient();
    const { data: profile } = await admin
      .from("profiles")
      .select("id")
      .eq("display_name", "Ali")
      .single();
    aliId = profile!.id;
  });

  afterAll(async () => {
    if (!service) return;
    await removeStorageObjects(service, uploadedPaths);
    await cleanupOrders(service, orderIds);
  });

  async function inProgressOrder(customerName: string) {
    const order = await createSyntheticOrder({
      admin,
      customerName,
      quotedSen: 12000,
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

  async function upload(orderId: string, contentType = "image/png"): Promise<UploadedEvidence> {
    const file = await uploadEvidenceObject(ali, orderId, contentType);
    uploadedPaths.push(file.objectPath);
    return file;
  }

  async function attachmentRows(orderId: string, purpose: "evidence" | "receipt") {
    const { data } = await service
      .from("job_attachments")
      .select("id, mime_type")
      .eq("order_id", orderId)
      .eq("purpose", purpose);
    return data ?? [];
  }

  it("accepts six files of every allowed type and refuses the seventh", async () => {
    const { order } = await inProgressOrder("Seven Files Customer");

    for (const contentType of ALLOWED_TYPES) {
      const file = await upload(order.id, contentType);
      const { error } = await registerEvidence(ali, order.id, file);
      expect(error, `${contentType} should be accepted`).toBeNull();
    }
    expect(await attachmentRows(order.id, "evidence")).toHaveLength(MAX_EVIDENCE_FILES);

    const seventh = await upload(order.id);
    const { error: refused } = await registerEvidence(ali, order.id, seventh);
    expect(refused?.details).toBe("CONFLICT");
    expect(refused?.message).toMatch(/at most 6 evidence files/i);
    expect(await attachmentRows(order.id, "evidence")).toHaveLength(MAX_EVIDENCE_FILES);

    // The receipt is a separate slot: one is allowed on top of six evidence files, a second is not.
    const receipt = await upload(order.id);
    const { error: receiptError } = await registerEvidence(ali, order.id, receipt, "receipt");
    expect(receiptError).toBeNull();
    const secondReceipt = await upload(order.id);
    const { error: secondReceiptError } = await registerEvidence(
      ali,
      order.id,
      secondReceipt,
      "receipt"
    );
    expect(secondReceiptError?.details).toBe("CONFLICT");
    expect(secondReceiptError?.message).toMatch(/only one receipt/i);
    expect(await attachmentRows(order.id, "evidence")).toHaveLength(MAX_EVIDENCE_FILES);
    expect(await attachmentRows(order.id, "receipt")).toHaveLength(1);
  });

  it("lets only one of two requests that race for the last free slot take it", async () => {
    for (let round = 1; round <= 3; round += 1) {
      const label = `race round ${round}`;
      const { order } = await inProgressOrder(`Last Slot Customer ${round}`);
      for (let index = 0; index < MAX_EVIDENCE_FILES - 1; index += 1) {
        const file = await upload(order.id);
        const { error } = await registerEvidence(ali, order.id, file);
        expect(error, `${label}: file ${index + 1}`).toBeNull();
      }

      const contenders = [await upload(order.id), await upload(order.id)];
      const results = await Promise.all(
        contenders.map((file) => registerEvidence(ali, order.id, file))
      );
      const wins = results.filter((result) => result.error === null);
      const refusals = results.filter((result) => result.error !== null);
      expect(wins, `${label}: exactly one request takes the sixth slot`).toHaveLength(1);
      expect(refusals).toHaveLength(1);
      expect(refusals[0].error?.details).toBe("CONFLICT");
      expect(refusals[0].error?.message).toMatch(/at most 6 evidence files/i);

      expect(await attachmentRows(order.id, "evidence"), label).toHaveLength(MAX_EVIDENCE_FILES);
      const { data: events } = await service
        .from("order_events")
        .select("id")
        .eq("order_id", order.id)
        .eq("event_type", "attachment_added");
      expect(events, `${label}: one audit event per stored file`).toHaveLength(MAX_EVIDENCE_FILES);
    }
  });

  it("lets only one of two simultaneous receipts through", async () => {
    const { order } = await inProgressOrder("Receipt Race Customer");
    const contenders = [await upload(order.id), await upload(order.id)];
    const results = await Promise.all(
      contenders.map((file) => registerEvidence(ali, order.id, file, "receipt"))
    );
    expect(results.filter((result) => result.error === null)).toHaveLength(1);
    const refusal = results.find((result) => result.error !== null);
    expect(refusal?.error?.details).toBe("CONFLICT");
    expect(await attachmentRows(order.id, "receipt")).toHaveLength(1);
  });

  describe("size and type are enforced by the database as well as the form", () => {
    const cases: Array<{ contentType: string; sizeBytes: number; expected: RegExp }> = [
      // The size gate runs before the object lookup, so a size inside the limit gets as far as
      // "does not match" (there is no such object), while a size over the limit is refused earlier.
      { contentType: "image/png", sizeBytes: 5_242_880, expected: /does not match/i },
      { contentType: "image/png", sizeBytes: 5_242_881, expected: /exceeds the allowed size/i },
      { contentType: "application/pdf", sizeBytes: 10_485_760, expected: /does not match/i },
      { contentType: "application/pdf", sizeBytes: 10_485_761, expected: /exceeds the allowed size/i },
      { contentType: "video/mp4", sizeBytes: 20_971_520, expected: /does not match/i },
      { contentType: "video/mp4", sizeBytes: 20_971_521, expected: /exceeds the allowed size/i },
      { contentType: "image/gif", sizeBytes: 1_000, expected: /unsupported file type/i },
      { contentType: "text/html", sizeBytes: 1_000, expected: /unsupported file type/i },
      { contentType: "image/png", sizeBytes: 0, expected: /file size is required/i },
    ];

    it.each(cases)(
      "$contentType at $sizeBytes bytes -> $expected",
      async ({ contentType, sizeBytes, expected }) => {
        const { order } = await inProgressOrder("File Rule Customer");
        const { error } = await ali.rpc("register_attachment", {
          p_order_id: order.id,
          p_object_path: `orders/${order.id}/${crypto.randomUUID()}.png`,
          p_file_name: "rule-check.png",
          p_mime_type: contentType,
          p_size_bytes: sizeBytes,
          p_purpose: "evidence",
        });
        expect(error?.message).toMatch(expected);
        expect(await attachmentRows(order.id, "evidence")).toHaveLength(0);
      }
    );

    it("refuses a path outside the order's own folder", async () => {
      const { order } = await inProgressOrder("Path Rule Customer");
      const other = await inProgressOrder("Other Folder Customer");
      const file = await upload(other.order.id);
      const { error } = await ali.rpc("register_attachment", {
        p_order_id: order.id,
        p_object_path: file.objectPath,
        p_file_name: "wrong-folder.png",
        p_mime_type: file.contentType,
        p_size_bytes: file.sizeBytes,
        p_purpose: "evidence",
      });
      expect(error?.message).toMatch(/invalid object path/i);
      expect(await attachmentRows(order.id, "evidence")).toHaveLength(0);
    });
  });

  it("refuses new evidence once the job is Job Done, in the table and in the bucket", async () => {
    const { order, started } = await inProgressOrder("Late Evidence Customer");
    const early = await upload(order.id);
    const { error: completeError } = await ali.rpc("complete_order", {
      p_order_id: order.id,
      p_expected_version: started.version,
      p_work_done: "Done before the late upload",
      p_extra_charges_sen: 0,
      p_remarks: null,
    });
    expect(completeError).toBeNull();

    const { error: lateRegister } = await registerEvidence(ali, order.id, early);
    expect(lateRegister?.details).toBe("CONFLICT");
    expect(lateRegister?.message).toMatch(/in progress/i);

    // The bucket policy applies the same status rule, so a new object cannot even be stored. Any other
    // failure (network, auth) must not pass for this rule, so the refusal has to be a policy refusal; an
    // object that is stored by mistake is tracked so the cleanup in afterAll still removes it.
    const refusal = await uploadEvidenceObject(ali, order.id).then(
      (stored) => {
        uploadedPaths.push(stored.objectPath);
        return null;
      },
      (error: unknown) => error
    );
    expect(refusal, "a new object must be refused once the job is Job Done").not.toBeNull();
    expect(String((refusal as { message?: unknown } | null)?.message ?? refusal)).toMatch(
      /row-level security|policy|unauthori[sz]ed|not allowed|forbidden/i
    );
    expect(await attachmentRows(order.id, "evidence")).toHaveLength(0);
  });

  it("never half-counts a photo that is registered at the same moment as completion", async () => {
    for (let round = 1; round <= 4; round += 1) {
      const label = `completion race round ${round}`;
      const { order, started } = await inProgressOrder(`Photo Race Customer ${round}`);
      const photo = await upload(order.id);

      const [registered, completed] = await Promise.all([
        registerEvidence(ali, order.id, photo),
        ali.rpc("complete_order", {
          p_order_id: order.id,
          p_expected_version: started.version,
          p_work_done: "Completed while a photo was uploading",
          p_extra_charges_sen: 0,
          p_remarks: null,
        }),
      ]);
      // Registering does not change the order version, so completion always succeeds.
      expect(completed.error, `${label}: completion`).toBeNull();

      const attached = (await attachmentRows(order.id, "evidence")).length;
      const { data: flags } = await service
        .from("review_flags")
        .select("rule_code")
        .eq("order_id", order.id);
      const hasNoPhotoFlag = (flags ?? []).some((flag) => flag.rule_code === "NO_PHOTO");

      if (registered.error === null) {
        // The photo won the order lock: it is stored and the job must not be flagged as photo-less.
        expect(attached, label).toBe(1);
        expect(hasNoPhotoFlag, `${label}: a stored photo must suppress NO_PHOTO`).toBe(false);
      } else {
        // Completion won: the photo was refused, so nothing is stored and the flag must be raised.
        expect(registered.error.message).toMatch(/in progress/i);
        expect(attached, label).toBe(0);
        expect(hasNoPhotoFlag, `${label}: no stored photo means NO_PHOTO`).toBe(true);
      }
    }
  });

  describe("stored evidence is private and previewed with a short-lived signed link", () => {
    it("lets the assigned technician and the manager preview a file, and nobody else", async () => {
      const { order } = await inProgressOrder("Private Preview Customer");
      const file = await upload(order.id);
      const { error } = await registerEvidence(ali, order.id, file);
      expect(error).toBeNull();

      for (const [who, client] of [
        ["the manager", manager],
        ["the assigned technician", ali],
      ] as const) {
        const { data, error: signError } = await client.storage
          .from("job-evidence")
          .createSignedUrl(file.objectPath, 60);
        expect(signError, `${who} can request a signed link`).toBeNull();
        const response = await fetch(data!.signedUrl);
        expect(response.ok, `${who}'s signed link opens the file`).toBe(true);
        expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual([
          0x89, 0x50, 0x4e, 0x47,
        ]);
      }

      // Another technician has no access to this order, so no signed link is issued.
      const { data: johnLink, error: johnError } = await john.storage
        .from("job-evidence")
        .createSignedUrl(file.objectPath, 60);
      expect(johnError).not.toBeNull();
      expect(johnLink).toBeNull();

      // An anonymous caller cannot read it, and the bucket has no public URL.
      const anonymous = await anonClient().storage.from("job-evidence").download(file.objectPath);
      expect(anonymous.error).not.toBeNull();
      const publicUrl = service.storage.from("job-evidence").getPublicUrl(file.objectPath).data
        .publicUrl;
      const publicResponse = await fetch(publicUrl);
      expect(publicResponse.ok).toBe(false);
    });
  });
});
