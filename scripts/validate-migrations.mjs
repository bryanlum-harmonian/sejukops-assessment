#!/usr/bin/env node
/**
 * Offline migration sanity checks (no database required).
 * Verifies statement balance, required objects, and common security invariants.
 * Real SQL execution is performed in CI/local Supabase when available.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = "supabase/migrations";
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const all = files.map((f) => ({ file: f, sql: readFileSync(join(dir, f), "utf8") }));
const combined = all.map((f) => f.sql).join("\n");
const errors = [];
const warnings = [];

for (const { file, sql } of all) {
  const dollarQuotes = (sql.match(/\$\$/g) ?? []).length;
  if (dollarQuotes % 2 !== 0) errors.push(`${file}: unbalanced $$ dollar quotes`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (inSingle) {
      if (ch === "'" && next === "'") i++;
      else if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '"' && next === '"') i++;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === "(" ) depth++;
    else if (ch === ")") depth--;
    if (depth < 0) { errors.push(`${file}: unbalanced parentheses`); break; }
  }
  if (depth !== 0) errors.push(`${file}: unbalanced parentheses (depth ${depth})`);
}

const required = [
  "create table if not exists public.orders",
  "create table if not exists public.service_completions",
  "create table if not exists public.notifications",
  "alter table public.orders enable row level security",
  "alter table public.service_completions enable row level security",
  "alter table public.notifications enable row level security",
  "create or replace function public.complete_order",
  "create or replace function public.complete_order_with_payment",
  "create or replace function public.metric_daily_completions",
  "create or replace function public.ai_workload_insight",
  "create or replace function public.create_order",
  "create or replace function public.assign_order",
  "create or replace function public.start_order",
  "create or replace function public.review_order",
  "create or replace function public.close_order",
  "revoke all on all tables in schema public from anon",
  "'job-evidence'",
];
for (const token of required) {
  if (!combined.includes(token)) errors.push(`Missing required SQL: ${token}`);
}

const dangerous = [
  /grant\s+all\s+on\s+all\s+tables\s+in\s+schema\s+public\s+to\s+anon/i,
  /grant\s+execute\s+on\s+all\s+functions\s+in\s+schema\s+public\s+to\s+anon/i,
  /create\s+policy[\s\S]{0,120}using\s*\(\s*true\s*\)/i,
];
for (const pattern of dangerous) {
  if (pattern.test(combined)) errors.push(`Dangerous grant/policy pattern: ${pattern}`);
}

// The seed helper is repaired in a dedicated forward-only migration because
// 20261211060000_scope_hardening.sql was already applied before that fix.
if (!existsSync(join(dir, "20261211070000_seed_payment_safety.sql"))) {
  errors.push("Missing seed payment-safety migration");
}

for (const fn of [
  "create_order", "assign_order", "start_order", "complete_order",
  "review_order", "close_order", "reschedule_order", "register_attachment",
  "remove_attachment", "acknowledge_flag", "list_technicians", "search_orders",
  "metric_completed_jobs", "metric_completed_amount_sen",
  "metric_technician_leaderboard", "metric_daily_completions",
  "ai_resolve_technician", "ai_completed_jobs", "ai_top_technicians",
  "ai_workload_insight", "complete_order_with_payment", "mark_notification_read",
  "list_scoped_branches", "enforce_completion_money_bounds",
]) {
  const match = combined.match(new RegExp(`create or replace function public\\.${fn}\\s*\\(([^)]*)\\)`, "i"));
  if (!match) { errors.push(`Function ${fn} not found`); continue; }
  const args = match[1];
  const revoke = new RegExp(`revoke all on function public\\.${fn}\\s*\\([^)]*\\) from public, anon`, "i");
  if (!revoke.test(combined)) errors.push(`Function ${fn} missing PUBLIC/anon revoke (${args})`);
}

if (!/on conflict \(order_id, type, \(coalesce\(recipient_user_id/.test(combined)) {
  warnings.push("Completion notification uniqueness expression not found");
}
if (!/auth\.uid\(\)/.test(combined)) errors.push("No auth.uid() actor checks found");

console.log(`Checked ${files.length} migration files: ${files.join(", ")}`);
if (warnings.length) console.log(`Warnings:\n- ${warnings.join("\n- ")}`);
if (errors.length) {
  console.error(`FAILED:\n- ${errors.join("\n- ")}`);
  process.exit(1);
}
console.log("Migration structural checks passed.");