#!/usr/bin/env node
/**
 * Runs only the database-backed Vitest files (tests/integration) and refuses to start unless a LOCAL
 * Supabase stack is configured and reachable. `npm test` skips those files quietly when the environment is
 * missing; this command never does, so a green result here means the SQL rules were actually exercised.
 *
 *   npm run db:start && npm run db:reset && npm run db:seed
 *   export NEXT_PUBLIC_SUPABASE_URL=...  NEXT_PUBLIC_SUPABASE_ANON_KEY=...  SUPABASE_SERVICE_ROLE_KEY=...
 *   export SEED_USER_PASSWORD=...        # the same password the seed used
 *   npm run test:integration
 *
 * The first three values come from `npx supabase status -o env` (API_URL, ANON_KEY, SERVICE_ROLE_KEY).
 * The tests create and delete real rows, so a hosted project URL is rejected here and again in the tests.
 */
import { spawnSync } from "node:child_process";

const required = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SEED_USER_PASSWORD",
];
const missing = required.filter((name) => !process.env[name]);
if (missing.length > 0) {
  console.error(`Missing environment: ${missing.join(", ")}`);
  console.error("Start the local stack (npm run db:start), seed it (npm run db:reset && npm run db:seed),");
  console.error("then export the values from `npx supabase status -o env`. See README: database-backed tests.");
  process.exit(1);
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
let hostname = "";
try {
  hostname = new URL(url).hostname;
} catch {
  // handled below
}
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(hostname)) {
  console.error("NEXT_PUBLIC_SUPABASE_URL is not a local Supabase stack. Refusing to run: these tests write data.");
  console.error("Use the API URL printed by `npx supabase status` (http://127.0.0.1:54321).");
  process.exit(1);
}

try {
  const response = await fetch(new URL("/auth/v1/health", url), {
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
} catch (error) {
  console.error(`The local Supabase stack is not reachable at ${url} (${error.message}).`);
  console.error("Run `npm run db:start` and wait for it to finish, then try again.");
  process.exit(1);
}

const windows = process.platform === "win32";
const result = spawnSync(windows ? "npx.cmd" : "npx", ["vitest", "run", "tests/integration"], {
  stdio: "inherit",
  shell: windows,
});
process.exit(result.status ?? 1);
