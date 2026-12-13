#!/usr/bin/env node
/**
 * Provision synthetic demo auth users and seed demo data.
 *
 * Requires an isolated local/hosted Supabase project and a service-role key
 * supplied via environment ONLY for this administrative operation. The app
 * runtime never uses this key. It is idempotent and never resets remote data.
 *
 * Usage:
 *   $env:NEXT_PUBLIC_SUPABASE_URL="http://127.0.0.1:54321"
 *   $env:SUPABASE_SERVICE_ROLE_KEY="..."
 *   $env:SEED_USER_PASSWORD="..."
 *   npm run db:seed
 */

import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const password = process.env.SEED_USER_PASSWORD;

if (!url || !serviceKey || !password) {
  console.error(
    "Missing env. Set NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and SEED_USER_PASSWORD locally."
  );
  process.exit(1);
}
if (password.length < 12) {
  console.error("SEED_USER_PASSWORD must be at least 12 characters for synthetic demo accounts.");
  process.exit(1);
}

const supabase = createClient(url, serviceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const DEMO_USERS = [
  { email: "admin@sejukops.demo", displayName: "Demo Admin", role: "admin", branchCode: "SHA", allBranches: true },
  { email: "manager@sejukops.demo", displayName: "Demo Manager", role: "manager", branchCode: "SHA", allBranches: true },
  { email: "ali@sejukops.demo", displayName: "Ali", role: "technician", branchCode: "SHA", allBranches: false, contactPhone: "+60120000011" },
  { email: "john@sejukops.demo", displayName: "John", role: "technician", branchCode: "KUL", allBranches: false, contactPhone: "+60120000012" },
  { email: "bala@sejukops.demo", displayName: "Bala", role: "technician", branchCode: "PEN", allBranches: false, contactPhone: "+60120000013" },
  { email: "yusoff@sejukops.demo", displayName: "Yusoff", role: "technician", branchCode: "IPH", allBranches: false, contactPhone: "+60120000014" },
];

async function findUserIdByEmail(email) {
  let page = 1;
  for (;;) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 100 });
    if (error) throw error;
    const found = data.users.find((u) => u.email?.toLowerCase() === email.toLowerCase());
    if (found) return found.id;
    if (data.users.length < 100) return null;
    page += 1;
  }
}

const { data: branches, error: branchError } = await supabase.from("branches").select("id, code");
if (branchError) throw branchError;
const branchByCode = new Map(branches.map((b) => [b.code, b.id]));

const userIds = {};
for (const user of DEMO_USERS) {
  let id = await findUserIdByEmail(user.email);
  if (!id) {
    const { data, error } = await supabase.auth.admin.createUser({
      email: user.email,
      password,
      email_confirm: true,
    });
    if (error) throw error;
    id = data.user.id;
    console.log(`Created synthetic auth user ${user.email}`);
  } else {
    console.log(`Reusing synthetic auth user ${user.email}`);
  }
  userIds[user.email] = id;

  const { error: profileError } = await supabase.from("profiles").upsert(
    {
      id,
      display_name: user.displayName,
      role: user.role,
      branch_id: user.allBranches ? null : branchByCode.get(user.branchCode),
      all_branches: user.allBranches,
      active: true,
    },
    { onConflict: "id" }
  );
  if (profileError) throw profileError;
  if (user.contactPhone) {
    const { error: contactError } = await supabase.from("technician_contacts").upsert(
      { technician_id: id, contact_phone: user.contactPhone },
      { onConflict: "technician_id" }
    );
    if (contactError) throw contactError;
  }
}

const { error: seedError } = await supabase.rpc("seed_demo_data", {
  p_admin_id: userIds["admin@sejukops.demo"],
  p_manager_id: userIds["manager@sejukops.demo"],
  p_tech_ali: userIds["ali@sejukops.demo"],
  p_tech_john: userIds["john@sejukops.demo"],
  p_tech_bala: userIds["bala@sejukops.demo"],
  p_tech_yusoff: userIds["yusoff@sejukops.demo"],
});
if (seedError) throw seedError;

console.log("Seed complete: branches, service types, profiles and synthetic demo orders.");
console.log("Demo logins (use the SEED_USER_PASSWORD you set locally):");
for (const user of DEMO_USERS) console.log(`  ${user.role.padEnd(10)} ${user.email}`);
console.log("No real customer data or sendable phone numbers were created.");
