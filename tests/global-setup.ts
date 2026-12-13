/**
 * Runs once before the suite. Without a local Supabase stack the integration files skip themselves, and a
 * green `npm test` would otherwise read as if the database rules (RLS, RPC workflow, concurrency,
 * storage) had been checked. Say so in the run output instead of leaving it to a "skipped" count.
 */
export default function setup() {
  // The same three values tests/integration/helpers.ts needs before it runs the database files. The URL is
  // not listed: it defaults to the local stack there, and a non-local URL is refused in helpers.ts.
  const required = [
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    "SUPABASE_SERVICE_ROLE_KEY",
    "SEED_USER_PASSWORD",
  ];
  const missing = required.filter((name) => !process.env[name]);
  if (missing.length === 0) return;

  const bar = "=".repeat(78);
  console.warn(
    [
      "",
      bar,
      "NOTICE: database-backed tests will be SKIPPED (tests/integration/*).",
      `Missing environment: ${missing.join(", ")}`,
      "This run does not check RLS, the SQL workflow functions, concurrency or Storage rules.",
      "To run them: `npm run db:start`, `npm run db:reset`, `npm run db:seed`, then `npm run test:integration`",
      "(see README: \"Run the database-backed tests\").",
      bar,
      "",
    ].join("\n")
  );
}
