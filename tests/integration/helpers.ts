import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export const LOCAL_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
export const LOCAL_ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
export const LOCAL_SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
export const DEMO_PASSWORD = process.env.SEED_USER_PASSWORD ?? "";

export const DEMO_EMAILS = {
  admin: "admin@sejukops.demo",
  manager: "manager@sejukops.demo",
  ali: "ali@sejukops.demo",
  john: "john@sejukops.demo",
  bala: "bala@sejukops.demo",
  yusoff: "yusoff@sejukops.demo",
} as const;

const LOCAL_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/** True only for a Supabase stack running on this machine (`supabase start`). */
export function isLocalSupabaseUrl(url: string): boolean {
  try {
    return LOCAL_HOSTNAMES.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * The integration suite creates and deletes real orders, Storage objects and Auth users, so it runs
 * only when the secrets are present AND the URL is the local stack. A hosted URL is a hard error, not a
 * silent skip: a shell that still holds hosted values must never write test rows into hosted data.
 */
export function isIntegrationConfigured(): boolean {
  if (!(LOCAL_ANON && LOCAL_SERVICE && DEMO_PASSWORD)) return false;
  assertLocalStack();
  return true;
}

/** Also called by every client constructor below, so a new test file cannot skip the check. */
function assertLocalStack(): void {
  if (!isLocalSupabaseUrl(LOCAL_URL)) {
    throw new Error(
      "Refusing to run the integration tests: NEXT_PUBLIC_SUPABASE_URL is not a local Supabase stack. " +
        "Use the URL and keys printed by `supabase status` (http://127.0.0.1:54321), never a hosted project."
    );
  }
}

export async function signInAs(email: string): Promise<SupabaseClient> {
  assertLocalStack();
  const client = createClient(LOCAL_URL, LOCAL_ANON, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { error } = await client.auth.signInWithPassword({ email, password: DEMO_PASSWORD });
  if (error) throw error;
  return client;
}

export function serviceClient(): SupabaseClient {
  assertLocalStack();
  return createClient(LOCAL_URL, LOCAL_SERVICE, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export function anonClient(): SupabaseClient {
  assertLocalStack();
  return createClient(LOCAL_URL, LOCAL_ANON, { auth: { persistSession: false } });
}

/** Create a clean synthetic order through the admin RPC as the given admin. */
export async function createSyntheticOrder(params: {
  admin: SupabaseClient;
  customerName: string;
  quotedSen?: number;
  technicianId?: string | null;
  branchId?: string | null;
}) {
  const { data: serviceType, error } = await params.admin
    .from("service_types")
    .select("id")
    .eq("name", "Cleaning")
    .single();
  if (error || !serviceType) throw error ?? new Error("service type missing");
  let branchId = params.branchId ?? null;
  if (!branchId) {
    const { data: branch } = await params.admin
      .from("branches")
      .select("id")
      .eq("code", "SHA")
      .single();
    branchId = branch?.id ?? null;
  }
  const { data, error: createError } = await params.admin.rpc("create_order", {
    p_customer_name: params.customerName,
    p_customer_phone: "+60129990000",
    p_service_address: "Test address",
    p_problem_description: "Integration test problem",
    p_service_type_id: serviceType.id,
    p_quoted_price_sen: params.quotedSen ?? 12000,
    p_assigned_technician_id: params.technicianId ?? null,
    p_admin_notes: null,
    p_branch_id: branchId,
    p_scheduled_at: null,
  });
  if (createError) throw createError;
  return data;
}

export async function getProfileId(client: SupabaseClient, email: string): Promise<string> {
  const { data, error } = await client
    .from("profiles")
    .select("id")
    .eq("display_name", email.startsWith("ali") ? "Ali" : email.startsWith("john") ? "John" : "Bala")
    .maybeSingle();
  if (error || !data) throw error ?? new Error("profile not found");
  return data.id;
}

export interface UploadedEvidence {
  objectPath: string;
  sizeBytes: number;
  contentType: string;
}

const EXTENSION_BY_TYPE: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "application/pdf": "pdf",
};

/**
 * Upload a tiny real object to the private job-evidence bucket as `client`. `register_attachment`
 * accepts metadata only when it matches an existing Storage object owned by the caller, so any test of
 * attachment rules must upload first. The caller removes `objectPath` afterwards.
 */
export async function uploadEvidenceObject(
  client: SupabaseClient,
  orderId: string,
  contentType = "image/png"
): Promise<UploadedEvidence> {
  const extension = EXTENSION_BY_TYPE[contentType] ?? "bin";
  const objectPath = `orders/${orderId}/${crypto.randomUUID()}.${extension}`;
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const { error } = await client.storage
    .from("job-evidence")
    .upload(objectPath, new Blob([bytes], { type: contentType }), { contentType, upsert: false });
  if (error) throw error;
  return { objectPath, sizeBytes: bytes.length, contentType };
}

/** Register an uploaded object as evidence (or the single receipt) through the real RPC. */
export function registerEvidence(
  client: SupabaseClient,
  orderId: string,
  file: UploadedEvidence,
  purpose: "evidence" | "receipt" = "evidence"
) {
  return client.rpc("register_attachment", {
    p_order_id: orderId,
    p_object_path: file.objectPath,
    p_file_name: `test-${purpose}.${file.objectPath.split(".").pop()}`,
    p_mime_type: file.contentType,
    p_size_bytes: file.sizeBytes,
    p_purpose: purpose,
  });
}

export async function removeStorageObjects(service: SupabaseClient, paths: string[]) {
  if (paths.length > 0) await service.storage.from("job-evidence").remove(paths);
}

export async function cleanupOrders(service: SupabaseClient, orderIds: string[]) {
  if (orderIds.length === 0) return;
  await service.from("review_flags").delete().in("order_id", orderIds);
  await service.from("whatsapp_deliveries").delete().in("order_id", orderIds);
  await service.from("supervisor_assessments").delete().in("order_id", orderIds);
  await service.from("notifications").delete().in("order_id", orderIds);
  await service.from("reviews").delete().in("order_id", orderIds);
  await service.from("service_completions").delete().in("order_id", orderIds);
  await service.from("payments").delete().in("order_id", orderIds);
  await service.from("job_attachments").delete().in("order_id", orderIds);
  await service.from("order_events").delete().in("order_id", orderIds);
  await service.from("orders").delete().in("id", orderIds);
}

/**
 * Remove only synthetic users created by an integration test, including any
 * rows left by an interrupted run. Prefixes are deliberately narrow so this
 * can never target the focused demo accounts.
 */
export async function cleanupSyntheticUsers(
  service: SupabaseClient,
  prefixes: string[]
): Promise<void> {
  // A short or demo-like prefix could match real accounts: refuse it before listing anything.
  for (const prefix of prefixes) {
    if (prefix.length < 8 || Object.values(DEMO_EMAILS).some((email) => email.startsWith(prefix))) {
      throw new Error(`cleanupSyntheticUsers refuses the prefix "${prefix}": use at least 8 characters that no demo account starts with.`);
    }
  }
  const ids: string[] = [];
  let page = 1;
  for (;;) {
    const { data, error } = await service.auth.admin.listUsers({ page, perPage: 100 });
    if (error) throw error;
    const users = data.users.filter((user) =>
      prefixes.some((prefix) => user.email?.startsWith(prefix))
    );
    ids.push(...users.map((user) => user.id));
    if (data.users.length < 100) break;
    page += 1;
  }
  if (ids.length === 0) return;

  // Deactivate first. complete_order() sends a manager alert to every ACTIVE manager in scope, so a
  // temporary manager keeps receiving alerts for orders that other test files complete at the same
  // moment, and each alert is a foreign key that blocks deleting the user. An inactive profile is
  // skipped by that loop, so the references stop growing while we clean up.
  await service.from("profiles").update({ active: false }).in("id", ids);

  const [created, assigned, ownedAttachments] = await Promise.all([
    service.from("orders").select("id").in("created_by", ids),
    service.from("orders").select("id").in("assigned_technician_id", ids),
    service.from("job_attachments").select("object_path").in("uploaded_by", ids),
  ]);
  if (created.error) throw created.error;
  if (assigned.error) throw assigned.error;
  if (ownedAttachments.error) throw ownedAttachments.error;

  const orderIds = [
    ...new Set(
      [...(created.data ?? []), ...(assigned.data ?? [])].map((order) => order.id)
    ),
  ];
  await cleanupOrders(service, orderIds);

  const paths = (ownedAttachments.data ?? []).map((attachment) => attachment.object_path);
  if (paths.length) {
    await service.storage.from("job-evidence").remove(paths);
  }

  // Clear remaining foreign-key references before deleting the auth user.
  async function clearReferences() {
    await service.from("orders").update({ assigned_technician_id: null }).in(
      "assigned_technician_id",
      ids
    );
    await service.from("review_flags").update({ acknowledged_by: null }).in(
      "acknowledged_by",
      ids
    );
    await service.from("notifications").update({ recipient_user_id: null }).in(
      "recipient_user_id",
      ids
    );
    await service.from("reviews").update({ closed_by: null }).in("closed_by", ids);
    await service.from("reviews").delete().in("reviewed_by", ids);
    await service.from("payments").delete().in("recorded_by", ids);
    await service.from("service_completions").delete().in("technician_id", ids);
    await service.from("job_attachments").delete().in("uploaded_by", ids);
    await service.from("order_events").delete().in("actor_id", ids);
    await service.from("profiles").delete().in("id", ids);
  }

  // A completion that read the manager list just before the deactivation can still add one alert, so
  // clear the references again and retry the delete a few times instead of failing the whole file.
  for (const id of ids) {
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      await clearReferences();
      const { error } = await service.auth.admin.deleteUser(id);
      lastError = error;
      if (!error) break;
      await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
    }
    if (lastError) throw lastError;
  }
}
