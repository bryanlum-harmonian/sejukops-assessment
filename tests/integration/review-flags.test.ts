import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  cleanupOrders,
  createSyntheticOrder,
  DEMO_EMAILS,
  isIntegrationConfigured,
  registerEvidence,
  removeStorageObjects,
  serviceClient,
  signInAs,
  uploadEvidenceObject,
} from "./helpers";

/**
 * T19 against the real `complete_order` function. The two supervisor flags are deterministic SQL
 * rules, so the thresholds are pinned here at their exact edges. The flags only ever inform a manager:
 * they never block completion or review.
 *
 *   PRICE_VARIANCE  final amount > 1.3 x quote AND extra charges >= RM50 (quote RM0: extras >= RM50)
 *   NO_PHOTO        no evidence file whose type is image/*  (PDF, video and receipts do not count)
 */

const enabled = isIntegrationConfigured();
const orderIds: string[] = [];
const uploadedPaths: string[] = [];

describe.skipIf(!enabled)("supervisor review flags (T19)", () => {
  let admin: SupabaseClient;
  let manager: SupabaseClient;
  let ali: SupabaseClient;
  let service: SupabaseClient;
  let aliId: string;
  let managerId: string;

  beforeAll(async () => {
    admin = await signInAs(DEMO_EMAILS.admin);
    manager = await signInAs(DEMO_EMAILS.manager);
    ali = await signInAs(DEMO_EMAILS.ali);
    service = serviceClient();
    const { data: profiles } = await admin
      .from("profiles")
      .select("id, display_name")
      .in("display_name", ["Ali", "Demo Manager"]);
    aliId = profiles!.find((profile) => profile.display_name === "Ali")!.id;
    managerId = profiles!.find((profile) => profile.display_name === "Demo Manager")!.id;
  });

  afterAll(async () => {
    if (!service) return;
    await removeStorageObjects(service, uploadedPaths);
    await cleanupOrders(service, orderIds);
  });

  /**
   * Create a job for Ali, attach the given evidence files, complete it, and return the flags the
   * database raised. `receipts` are registered with the receipt purpose.
   */
  async function completeJob(options: {
    customerName: string;
    quoteSen?: number;
    extraSen?: number;
    evidenceTypes?: string[];
    receiptTypes?: string[];
  }) {
    const order = await createSyntheticOrder({
      admin,
      customerName: options.customerName,
      quotedSen: options.quoteSen ?? 12000,
      technicianId: aliId,
    });
    orderIds.push(order.id);
    const { data: started, error: startError } = await ali.rpc("start_order", {
      p_order_id: order.id,
      p_expected_version: order.version,
    });
    expect(startError).toBeNull();

    for (const [purpose, types] of [
      ["evidence", options.evidenceTypes ?? []],
      ["receipt", options.receiptTypes ?? []],
    ] as const) {
      for (const contentType of types) {
        const file = await uploadEvidenceObject(ali, order.id, contentType);
        uploadedPaths.push(file.objectPath);
        const { error } = await registerEvidence(ali, order.id, file, purpose);
        expect(error, `${purpose} ${contentType} is stored`).toBeNull();
      }
    }

    const { error: completeError } = await ali.rpc("complete_order", {
      p_order_id: order.id,
      p_expected_version: started.version,
      p_work_done: "Completed for the flag rules",
      p_extra_charges_sen: options.extraSen ?? 0,
      p_remarks: null,
    });
    expect(completeError, "completion is never blocked by a flag").toBeNull();

    const { data: flags } = await service
      .from("review_flags")
      .select("id, rule_code, state, severity")
      .eq("order_id", order.id);
    return { order, flags: flags ?? [] };
  }

  const priceCases = [
    { name: "extras of exactly RM50 on a 50% overrun", quoteSen: 10_000, extraSen: 5_000, flagged: true },
    { name: "extras one sen under RM50 on a 49.99% overrun", quoteSen: 10_000, extraSen: 4_999, flagged: false },
    { name: "a final of exactly 1.3x the quote is not over 30%", quoteSen: 20_000, extraSen: 6_000, flagged: false },
    { name: "a final one sen over 1.3x the quote", quoteSen: 20_000, extraSen: 6_001, flagged: true },
    { name: "RM50 extras on a large quote stay under 30%", quoteSen: 100_000, extraSen: 5_000, flagged: false },
    { name: "no extra charges", quoteSen: 10_000, extraSen: 0, flagged: false },
    { name: "a RM0 quote with RM50 extras", quoteSen: 0, extraSen: 5_000, flagged: true },
    { name: "a RM0 quote with extras under RM50", quoteSen: 0, extraSen: 4_999, flagged: false },
  ];

  it.each(priceCases)(
    "PRICE_VARIANCE: $name -> flagged: $flagged",
    async ({ name, quoteSen, extraSen, flagged }) => {
      const { flags } = await completeJob({ customerName: `Flag ${name}`.slice(0, 60), quoteSen, extraSen });
      // No photo is attached, so NO_PHOTO is always present; each rule appears at most once.
      expect(flags.map((flag) => flag.rule_code).sort()).toEqual(
        flagged ? ["NO_PHOTO", "PRICE_VARIANCE"] : ["NO_PHOTO"]
      );
      expect(flags.every((flag) => flag.state === "open" && flag.severity === "warning")).toBe(true);
    }
  );

  const photoCases = [
    { name: "a PNG photo", evidenceTypes: ["image/png"], noPhoto: false },
    { name: "a JPEG photo", evidenceTypes: ["image/jpeg"], noPhoto: false },
    { name: "a WebP photo", evidenceTypes: ["image/webp"], noPhoto: false },
    { name: "one photo among a PDF and a video", evidenceTypes: ["application/pdf", "video/mp4", "image/webp"], noPhoto: false },
    { name: "only a PDF", evidenceTypes: ["application/pdf"], noPhoto: true },
    { name: "only videos", evidenceTypes: ["video/mp4", "video/webm"], noPhoto: true },
    { name: "no files at all", evidenceTypes: [], noPhoto: true },
  ];

  it.each(photoCases)(
    "NO_PHOTO: $name -> flagged: $noPhoto",
    async ({ name, evidenceTypes, noPhoto }) => {
      const { flags } = await completeJob({ customerName: `Photo ${name}`.slice(0, 60), evidenceTypes });
      expect(flags.map((flag) => flag.rule_code)).toEqual(noPhoto ? ["NO_PHOTO"] : []);
    }
  );

  it("NO_PHOTO: an image that is only a receipt is not evidence of the work", async () => {
    const { flags } = await completeJob({
      customerName: "Photo receipt only",
      receiptTypes: ["image/png"],
    });
    expect(flags.map((flag) => flag.rule_code)).toEqual(["NO_PHOTO"]);
  });

  it("lets a manager acknowledge each flag once, with one audit event, while flags never block review", async () => {
    const { order, flags } = await completeJob({
      customerName: "Acknowledge Customer",
      quoteSen: 10_000,
      extraSen: 5_000,
    });
    expect(flags.map((flag) => flag.rule_code).sort()).toEqual(["NO_PHOTO", "PRICE_VARIANCE"]);
    const price = flags.find((flag) => flag.rule_code === "PRICE_VARIANCE")!;
    const noPhoto = flags.find((flag) => flag.rule_code === "NO_PHOTO")!;

    async function acknowledgementEvents(orderId: string, flagId: string) {
      const { data } = await service
        .from("order_events")
        .select("actor_id, metadata")
        .eq("order_id", orderId)
        .eq("event_type", "flag_acknowledged");
      return (data ?? []).filter((event) => event.metadata?.flag_id === flagId);
    }

    // A technician cannot acknowledge a flag, and the flag stays open.
    const { error: technicianError } = await ali.rpc("acknowledge_flag", { p_flag_id: price.id });
    expect(technicianError?.message).toMatch(/manager role/i);
    expect(await acknowledgementEvents(order.id, price.id)).toHaveLength(0);

    // Open flags do not stop the manager from reviewing the job.
    const { data: jobDone } = await service.from("orders").select("version").eq("id", order.id).single();
    const { error: reviewError } = await manager.rpc("review_order", {
      p_order_id: order.id,
      p_expected_version: jobDone!.version,
      p_review_notes: "Reviewed with the flags still open",
    });
    expect(reviewError).toBeNull();

    // The manager acknowledges: state, who and when are recorded, and one audit event is written.
    const { data: acknowledged, error } = await manager.rpc("acknowledge_flag", { p_flag_id: price.id });
    expect(error).toBeNull();
    expect(acknowledged).toMatchObject({
      id: price.id,
      state: "acknowledged",
      acknowledged_by: managerId,
    });
    expect(acknowledged.acknowledged_at).toBeTruthy();
    const events = await acknowledgementEvents(order.id, price.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actor_id: managerId,
      metadata: { flag_id: price.id, rule_code: "PRICE_VARIANCE" },
    });

    // Acknowledging again changes nothing and adds no second event.
    const { data: again, error: againError } = await manager.rpc("acknowledge_flag", { p_flag_id: price.id });
    expect(againError).toBeNull();
    expect(again.acknowledged_at).toBe(acknowledged.acknowledged_at);
    expect(await acknowledgementEvents(order.id, price.id)).toHaveLength(1);

    // A double click is audited once. Three flags, each hit by six simultaneous requests: without the
    // row lock in migration 20261213100000 an overlap of two requests writes a second event, and with
    // this many contenders per flag an overlap is very likely. (The first flag is the one above.)
    const racing = [{ orderId: order.id, flagId: noPhoto.id }];
    for (const label of ["Race A", "Race B"]) {
      const extra = await completeJob({
        customerName: `Acknowledge ${label}`,
        quoteSen: 10_000,
        extraSen: 0,
      });
      racing.push({
        orderId: extra.order.id,
        flagId: extra.flags.find((flag) => flag.rule_code === "NO_PHOTO")!.id,
      });
    }
    for (const target of racing) {
      const results = await Promise.all(
        Array.from({ length: 6 }, () => manager.rpc("acknowledge_flag", { p_flag_id: target.flagId }))
      );
      expect(results.map((result) => result.error)).toEqual(Array(6).fill(null));
      expect(await acknowledgementEvents(target.orderId, target.flagId)).toHaveLength(1);
    }
  });
});
