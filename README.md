# SejukOps

SejukOps is a field-service operations app for the fictional Sejuk Sejuk Service Sdn Bhd, built for the Utopia
"Programmer Assessment – Operations System + AI Challenge". An admin creates and assigns jobs. A technician completes
them on a phone (photos, extra charges, optional payment). The system prepares the customer's "Job Done" WhatsApp message
and alerts the managers. A manager reviews and closes the job. A KPI dashboard and a controlled AI query window answer
operational questions from the real records.

Everything runs on synthetic data, with one exception on the live demo: Ali's WhatsApp contact is my own test phone, the
only number the live WhatsApp send can reach. There is no real customer contact and no payment processing.

- **Live demo:** https://sejukops-rouge.vercel.app. Sign-in is required and there is no sign-up page; the six demo accounts
  come from the seed script, and the login page has a button for each. Their shared password is in the submission note,
  not in this repository.
- **Where to start:** [HANDIN.md](HANDIN.md) is a ten-minute guided tour. This README covers
  [what I built](#what-i-built), [how to run it](#run-it-locally), [the tech stack](#tech-stack),
  [architecture decisions](#architecture-decisions), [how AI is integrated](#how-ai-is-integrated),
  [tests](#tests), [challenges and assumptions](#challenges-assumptions-and-trade-offs),
  [limitations](#limitations-and-next-steps) and a [self-assessment](#self-assessment).

## What I built

All three modules, the KPI dashboard, the AI query window and all three optional AI features. Status uses three words:
**implemented**, **partial** (works, but differs from the brief or has a stated gap) and **deferred** (not built). The
brief's items are requirements; everything else in this README is a design choice.

| Brief item | Status | Where it lives | Notes |
|---|---|---|---|
| Module 1: admin order form with an auto-generated order number | Implemented | `app/admin/orders/new`, `create_order` / `assign_order` in `supabase/migrations/20261211040300_rpc_create_assign.sql` | The database generates the number (`ORDER` plus a sequence from 1234), shown read-only as Order No. Choosing a technician fills in their branch. |
| Module 1 bonus: order summary; WhatsApp notification to the technician | Implemented: a draft with a deep link, plus a live send through the Meta Cloud API | `create-order-form.tsx`, `createOrderAction`, `assign-panel.tsx`, `app/api/whatsapp/send/route.ts` | The Order summary is read back from the saved row. The order page shows the assignment message for the technician with a pre-filled `wa.me` link once the technician has a contact number. On the live demo an admin can also send it as an approved WhatsApp template ("Send live test message", then confirm), to one allowlisted test phone only. A live send on 13 Dec arrived on that phone. Nothing is sent automatically. |
| Module 2: technician portal, up to 6 uploads, automatic final amount | Implemented | `app/technician/jobs`, `complete_order`, `register_attachment` | Fields follow the brief: Order ID, Work Done, Extra Charges, photos / video / PDF (max 6), Final Amount (auto-calculated), Remarks, Technician Name, Timestamp. The final amount is computed in SQL as quote plus extra charges. |
| Module 2 bonus: payment received; customer WhatsApp message; notify the manager | Implemented | `complete_order_with_payment`, `app/manager/review` | Payment amount, method and a receipt photo are recorded, not processed. One in-app alert per manager in scope is created in the same transaction. |
| Module 3: WhatsApp notification on Job Done with a deep link | Implemented as a draft and a deep link (the brief's example method); the customer message is not sent through Meta | `lib/notifications/whatsapp.ts`, `whatsapp-draft-card.tsx` | `complete_order` stores the brief's four-line message. The card shows it, a `wa.me` link with the message pre-filled, and Copy buttons. For synthetic demo numbers the link names no phone number. See [Limitations](#limitations-and-next-steps). |
| Basic system rules: New → Assigned → In Progress → Job Done → Reviewed → Closed; only the admin assigns; only the assigned technician completes; managers review; key actions traceable | Implemented, enforced in the database | `assign_order`, `start_order`, `complete_order`, `review_order`, `close_order`, `order_events` | Each rule is checked inside the SQL function (`tests/integration/security.test.ts`). Every transition writes an `order_events` row, shown as the timeline. The brief's sample status "Pending" is read as New or Assigned. |
| Authentication (bonus) | Implemented | Supabase Auth, `middleware.ts`, `lib/auth/guard.tsx`, `app/login` | Real email and password for six seeded accounts. Every page and API route checks the role on the server. |
| Bonus: KPI dashboard (weekly data, leaderboard, cards, charts, postpone / reschedule) | Implemented | `app/manager/dashboard`, `lib/queries/metrics.ts`, `metric_*` functions | The brief's metric names: Jobs Completed, Total Amount, Postpone / Reschedule. Today, this week, last week or a custom range of up to 90 days, in Malaysia time. |
| AI operations query window and the three sample questions | Implemented | `app/manager/assistant`, `app/api/ai/query`, `lib/ai/*` | Answers use the brief's format ("Technician Ali completed 3 jobs last week:" then one line per job; the AI may put the period first). See [How AI is integrated](#how-ai-is-integrated). |
| Optional AI: workflow supervisor | Implemented | `lib/ai/supervisor*.ts`, `app/api/ai/supervisor` | Two rule-based alerts in the brief's words, "Final amount much higher than quoted price" and "Job done but no photos uploaded", plus an optional written explanation. |
| Optional AI: document understanding | Implemented | `app/manager/documents`, `lib/ai/multimodal.ts` | Extracts customer name, service type, service details, amount and date into an editable preview; nothing is saved. A synthetic sample invoice is linked on the page. |
| Optional AI: which technician might be overloaded | Implemented | `ai_workload_insight`, `lib/ai/query-service.ts` | The brief's comparison of jobs completed with the team average, plus the same test on active jobs. See [Workload insight](#workload-insight). |

**Seeded demo data:** 11 orders across every status in three of the five branches (Shah Alam, Kuala Lumpur and Penang;
Johor Bahru and Ipoh start empty). Three of Ali's jobs are dated to the Monday-to-Sunday week before the day the seed runs,
so "What jobs did technician Ali complete last week?" lists them until the following Monday; re-run the seed to refresh
the dates. Because the dates are relative to the seed day, a view such as "Today" can be empty until a job is completed.

## Run it locally

Prerequisites: Node 22.x, npm and Docker (for the local Supabase stack). The commands work in bash, zsh and PowerShell
unless a variant is shown.

```bash
npm ci
npx supabase start               # first run pulls Docker images
npx supabase db reset --local    # applies every migration and supabase/seed.sql; local database only
npx supabase status -o env       # prints API_URL, ANON_KEY and SERVICE_ROLE_KEY for the next step
```

Create `.env.local` from the template and paste the local URL and anon key into it:

```bash
cp .env.example .env.local       # PowerShell: Copy-Item .env.example .env.local
# set NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 and NEXT_PUBLIC_SUPABASE_ANON_KEY=<ANON_KEY>
```

Create the six demo accounts and the demo records. The service-role key stays on the server: this script uses it to
create the accounts, and the app uses it only in server code (saving AI reviews, verifying WhatsApp webhooks). It never
reaches the browser.

```bash
export NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
export SUPABASE_SERVICE_ROLE_KEY=<SERVICE_ROLE_KEY>
export SEED_USER_PASSWORD=<any password of 12+ characters>
npm run db:seed
npm run dev                      # http://127.0.0.1:3000
```

PowerShell: replace each `export NAME=value` with `$env:NAME="value"`.

Sign in with `admin@sejukops.demo`, `manager@sejukops.demo`, `ali@sejukops.demo`, `john@sejukops.demo`,
`bala@sejukops.demo` or `yusoff@sejukops.demo` (the login page fills the email for you) and the password you chose. Ali,
John, Bala and Yusoff are technicians in different branches; the admin and the manager are all-branch accounts.

With no Bedrock model configured, the AI window answers through the rule-based parser and says so ("System query mode"),
so no AWS account is needed to run or review the app. Saving an AI review of a job (Manager → Review → a flagged job →
"Generate AI review") also needs `SUPABASE_SERVICE_ROLE_KEY` in `.env.local`.

### Run the database-backed tests

`npm test` always runs the unit tests. The database-backed files in `tests/integration` run only when the local stack is
configured, and `npm test` prints a notice when it skips them. To run them, and fail loudly if the stack is missing:

```bash
# with the stack running, seeded this week (re-run npm run db:seed after Monday, Malaysia time),
# and the four variables below exported in the same shell
export NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
export NEXT_PUBLIC_SUPABASE_ANON_KEY=<ANON_KEY>
export SUPABASE_SERVICE_ROLE_KEY=<SERVICE_ROLE_KEY>
export SEED_USER_PASSWORD=<the password used for the seed>
npm run test:integration
```

These tests create and delete real rows, so they refuse any Supabase URL that is not `127.0.0.1` or `localhost`. Do not
point them at a hosted project. For the browser suite: `npx playwright install chromium`, then
`npm run build && npm start`, then `npm run test:e2e` in a second shell with the same variables exported. Never point the
browser suite at the live demo: it creates orders and uploads files.

## Tech stack

- Next.js 15.5 (App Router, server actions) and React 19.1, in TypeScript 5
- Tailwind CSS 4
- Supabase: Auth, Postgres with row-level security, and private Storage, through supabase-js 2 and @supabase/ssr
- Amazon Bedrock through the Converse API (AWS SDK for JavaScript v3); the live demo uses Claude Haiku 5.5
- Recharts 2 for the dashboard charts, Zod 4 for every input
- Vitest and Playwright for tests
- Vercel hosting on Node 22

## Architecture decisions

```mermaid
flowchart LR
  Browser --> Next[Next.js App Router]
  Next --> Auth[Supabase Auth]
  Next --> RPC[Authenticated database functions]
  Next --> Storage[Private Supabase Storage]
  RPC --> DB[(Postgres + RLS)]
  RPC --> Events[Audit events / notifications / flags]
  Next --> AI[Controlled query service]
  AI --> RPC
  AI -. optional .-> Bedrock[Amazon Bedrock]
```

- **Postgres owns the rules.** Browser roles can only read, except that a signed-in user may change their own display
  name (`20261211040600_least_privilege.sql`). Every workflow transition (assign, start, complete, review, close,
  reschedule) is a `SECURITY DEFINER` function that checks the caller's role, ownership, status and an optimistic
  `version` while holding a row lock (`lock_order`). Attachment changes lock the order row and re-check its status.
  Server actions in `lib/actions` validate input with Zod and call these functions.
- **Workflow:** New → Assigned → In Progress → Job Done → Reviewed → Closed (stored as `new` … `closed`). Completing a job
  writes the completion, the status, an audit event, the customer message, one alert per manager in scope, the supervisor
  alerts and an optional payment in a single transaction. A repeated or simultaneous completion gets a conflict and
  writes nothing.
- **Access control:** row-level security limits admins and managers to their branch scope and technicians to their own
  assigned jobs. `middleware.ts` refreshes sessions and returns 401 JSON to API calls without a session; server-side
  guards check the role on every page.
- **Money** is integer sen, calculated on the server (`final = quote + extra charges`); a total sent by the browser is
  ignored. **Time** is stored in UTC, and every operational range is half-open, Monday to Monday, in Malaysia time
  (`lib/domain/dates.ts`). The dashboard and the AI share the same range helper, so they cannot disagree.
- **Evidence** goes to the private `job-evidence` bucket at `orders/<order>/<uuid>.<ext>`: at most 6 files per job (JPEG,
  PNG or WebP up to 5 MB; PDF up to 10 MB; MP4 or WebM up to 20 MB) plus one optional receipt. The browser uploads, then
  `register_attachment` checks the real stored object (owner, size, type) before recording it. Previews use signed links
  that expire after 5 minutes.
- **Data model.** `orders` holds the job (money in sen, an optimistic `version`, the assigned technician and branch).
  `service_completions`, `reviews` and `payments` each allow one row per order, one more guard against a double
  submission. `job_attachments` holds evidence and receipt metadata, `order_events` is the audit timeline,
  `notifications` holds the customer message and the manager alerts, and `review_flags` and `supervisor_assessments` hold
  the supervisor output. `profiles` carries the role and branch scope, `technician_contacts` keeps technicians' phone
  numbers apart from the profile, and `branches` and `service_types` are reference data. The `whatsapp_*` tables belong
  only to the optional Meta path.
- **Branch rules and simplifications.** There are five branches. A technician belongs to one branch and sees only the jobs
  assigned to them. An admin or manager sees their own branch unless their profile is marked all-branches, which the two
  demo accounts are, to keep the walkthrough simple. One Manager role stands in for the brief's "manager/accounts": it
  reviews and closes jobs, sees payments and receives the completion alerts.

## How AI is integrated

Bedrock is optional and server-only, and it never gets a database connection. In the query window the model reads the
question and code fetches the records and writes the answer. For three short answers (a job count, a completed value and
the top technician) the model may then reword that answer, and the new wording is shown only if a checker finds the same
numbers, names and period and nothing else. The supervisor explanation and the extracted document fields are written by
the model, checked against a strict schema and labelled as AI output; they never change a job or save a field.

### The query window

Manager → AI Query (the Operations Query Window), served by `app/api/ai/query`. The brief's flow is: the manager asks, the
system interprets the question, retrieves the relevant records and formats the answer. Each step:

1. **Ask.** A manager types a question of up to 500 characters. Injection attempts, SQL, write commands and requests for
   contact details are refused before any model call (`lib/ai/intent.ts`).
2. **Interpret.** When Bedrock is configured, it classifies the question into one of five allowlisted intents and picks
   one of two answer layouts (answer first or period first). Its JSON must match a strict Zod schema, and a technician
   name is used only if it appears in the question; if the model names someone else, its reading is set aside and
   labelled as such. Otherwise, or if the model is slow (8 s), throttled or returns anything else, a rule-based parser
   does the same job.
3. **Retrieve.** The server, not the model, resolves the period (today, this week, last week or `YYYY-MM-DD` dates, in
   Malaysia time) and the manager's branch scope. It then calls one fixed read-only database function as the signed-in
   manager. The function checks the manager role and the branch scope itself: it runs as `SECURITY DEFINER`, so that
   check, not row-level security, is what limits it. Job lists stop at 20 rows and say how many more there are.
4. **Answer.** Code writes the answer from the returned rows in the brief's format, for example "Technician Ali completed
   3 jobs last week:" followed by one "ORDER1235 – Cleaning" line per job. For a count, a value or the top technician,
   Bedrock may then reword the answer. It receives only that answer and its facts, never the question or any customer
   detail. Its reply must keep every number, name and the period, and add nothing. The checker allows only a short list
   of plain words for each answer type, so any other word, number, name, period or symbol rejects the reply
   (`lib/ai/wording.ts`, with 144 test cases, 70 of them replies written to slip a wrong claim past it). Otherwise the
   code's text is shown. Job lists and workload answers are never reworded.

Each answer is labelled with how it was produced:

| Label | Meaning |
|---|---|
| AI wrote this answer from system records (checked) | Bedrock read the question, code fetched the records, and Bedrock's rewording passed every check |
| AI understood the question · answer built from system records | Bedrock read the question; code fetched the records and wrote the text |
| System query (AI unavailable) | No model is configured, or it failed; the rule-based parser read the question |
| System query (AI reading not used) | Bedrock named a technician the question does not contain, so its reading was set aside and the rule-based parser read the question |
| Checked by the system: nothing was queried | The question was refused or needs clarifying; no data was read |

Every answer also shows the branches, the exact Malaysia-time period and the source, "System service records".

Empty and unusual cases get a plain answer, never a guess: "Technician Ali completed no jobs last week.", "No jobs were
completed this week, so there is no top technician.", "No active technician named "Zed" was found in any branch.". An
ambiguous name asks for the full name, and "How many jobs were completed last month?" asks for a supported period. A
count for one named technician ("How many jobs for Ali this week?") is answered with that technician's job list. A
question about two technicians, a value for one technician, a count or value for one branch or service type, or a
question that leaves someone out ("everyone except Ali") gets a clarification or is declined, never a total for
everyone.

### Supported AI queries

Five read-only question types, for today, this week (Monday to Sunday), last week, or `YYYY-MM-DD` dates and ranges of up
to 90 days, all in Malaysia time. A question with no period uses This week, or the period chosen under the question box.

| Type | Example (each is also a button in the window) |
|---|---|
| Jobs completed by a named technician | "What jobs did technician Ali complete last week?" |
| Top technician | "Which technician completed the most jobs this week?" |
| Completed job count | "How many jobs were completed today?" |
| Possible overload | "Which technician might be overloaded this week?" |
| Completed job value | "What is the total completed job value this week?" |

### Workload insight

The brief's example compares one technician's jobs completed this week with the team average. The answer gives that
sentence, for example "Technician Bala completed 5 jobs last week, which is significantly higher than the team average
of 2.8.", when a technician has at least 3 completed jobs in the period and more than 1.5 times the team average. The
average covers every active technician in scope (up to 50). The same test then runs on active jobs (assigned or in
progress) right now, because a long list of open jobs is the more direct sign of overload. Both are labelled as a
possible workload signal for manager review, not a performance judgment, and the table under the answer shows the counts
behind them.

### Supervisor and documents

**AI Workflow Supervisor** (on every completed job in Manager → Review). Two fixed rules decide the alerts; the model only
explains them. "Job done but no photos uploaded" means no evidence file of type `image/*` (a PDF, video or receipt does
not count). "Final amount much higher than quoted price" means a final amount above 1.3 times the quote with extra charges
of at least RM50 (for a RM0 quote, extra charges of at least RM50). On a job with alerts, the manager can ask Bedrock for
one written explanation; it is validated, tied to a hash of the evidence and saved. Page loads never call Bedrock, and the
model cannot add or remove an alert or change the job.

**AI Document Understanding** (Manager → Documents): a synthetic PDF or image of up to 4 MB, a strict field schema with
`null` for unknown values, an editable preview, and nothing saved. A synthetic sample invoice is linked on the page.

### Limitations of the AI implementation

- Five question types only. Anything else is declined with a pointer to the examples, never guessed.
- Each question stands alone; there is no follow-up memory ("and John?" is not understood).
- Periods are today, this week, last week (Monday to Sunday, Malaysia time) and `YYYY-MM-DD` dates up to 90 days. The
  Malay "hari ini", "minggu ini" and "minggu lepas" are read as those three periods. "Yesterday", "last month", weekday
  names, month names and chat shorthand ("yday", "on Fri", "the 5th") get a clarification.
- Answers other than the workload insight count completed jobs only. A question about open, assigned, pending, cancelled
  or unfinished jobs gets a clarification, unless it is read as the workload question: on the live demo, the AI read
  "How many jobs are still pending today?" that way and gave the workload insight (completed and active jobs against
  the team average), not a pending count.
- Names must match an active technician in the manager's branches; an ambiguous name asks for the full name.
- Counts, values and the top technician cover all of the manager's branches. A count for one named technician becomes
  that technician's job list; a value for one technician, or a count or value for one branch or service type, gets a
  clarification or is declined (the KPI Dashboard has a branch filter).
- The model rewords only the count, value and top-technician answers, and only within the checks above. A reword that
  fails a check is not retried: the code's text is shown.
- Lists show at most 20 jobs ("…and N more."). The team-average comparison needs every technician in scope (up to 50) and
  is skipped above that.
- Bedrock calls share one 8-second budget per question and fall back to the parser. The limit is 20 questions per minute
  per user per server instance, held in memory.
- Supervisor explanations and document extraction use the model's own words. They are advisory, schema-checked and never
  change a job or save a field.

### Bedrock configuration

| Variable | Purpose |
|---|---|
| `AI_PROVIDER` | `bedrock` or `none`. With no model id the app behaves as `none`. |
| `AWS_REGION` | For example `ap-southeast-1`. |
| `BEDROCK_MODEL_ID` | Model or inference profile id. The deployed demo uses `global.anthropic.claude-haiku-5-5`. No model is hard-coded. |
| `VERCEL_AWS_ROLE_ARN` | Optional. On Vercel the app assumes this IAM role with short-lived OIDC credentials. Locally the normal AWS credential chain is used. |

The code calls the Converse API (`lib/ai/provider.ts`, `lib/ai/supervisor.ts`, `lib/ai/multimodal.ts`), which needs the
IAM action `bedrock:InvokeModel` on the configured model or inference profile; for a cross-Region profile, the policy must
also allow the underlying foundation models.

## Tests

| Layer | Command | What it covers |
|---|---|---|
| Static | `npm run typecheck`, `npm run lint`, `npm run validate:migrations` | Types, lint and offline migration checks |
| Unit | `npm test` | Money, Malaysia date ranges, validation, intent parsing, answer formats, the wording checker, WhatsApp messages, evidence slot counting, Bedrock failure modes |
| Database-backed | `npm run test:integration` | Real local Supabase and real signed-in roles: RLS matrix, workflow, concurrency, evidence limits, alert thresholds, metric boundaries, list filters, payments, AI retrieval |
| Browser | `npm run test:e2e` | Desktop and 390 px mobile journeys |

Latest local run (13 Dec 2026, final source, fresh `db reset` and seed): 31 test files and 462 tests passed, none
skipped (362 unit tests in 19 files, 100 database-backed tests in 12 files). The unit tests also pass with the time zone
set to UTC and to Los Angeles. Playwright: 24 passed and 8 expected skips (the live-AI cases, which need AWS, and the
two mobile-only cases on the desktop project).

What kind of evidence each result is:

| Kind | What it covers |
|---|---|
| Automated, real local database | The integration and browser suites run against a local Supabase stack with real signed-in roles |
| Automated, mocked | Bedrock failure modes and the AI wording step (`tests/unit/ai-provider-failures.test.ts`, `ai-query-service.test.ts`) use a mocked client, so they prove the handling, not the live service |
| Automated, browser | Playwright against a production build with the AI in rule-based mode (`AI_PROVIDER=none`) |
| Live | See [HANDIN.md](HANDIN.md#state-of-the-live-demo) for the checks run on the deployed build |
| Live, checked on my phone | A technician assignment message sent through Meta on 13 Dec arrived on the allowlisted test phone. The app itself receives no delivery receipts (see Limitations) |

Acceptance items with a dedicated proof test: T07 (a job accepts 6 evidence files and refuses the 7th; two requests racing
for the last slot leave exactly 6; a browser test adds six photos one at a time, removes one and adds a PDF), T09 (two
simultaneous completions, payments, starts, reviews and closes leave one winner, one conflict and one copy of every row),
T12 (counts on the exact edges of day and week ranges, 1 ms either side of Malaysia midnight), T16 (ten Bedrock failure
modes) and T19 (alert thresholds at the exact edges, no duplicates, audited acknowledgement). To check that the
concurrency tests are not vacuous, I removed the row lock in `lock_order` on a local database: all four concurrency tests
failed, and they passed again once it was restored. The six-photo browser test was checked the same way against the two
bugs it covers.

## Challenges, assumptions and trade-offs

- **The database is the authority, not the UI.** Doing the workflow in SQL functions costs some TypeScript convenience,
  but a bug or a forged request in the web layer cannot skip a rule. `lib/domain/state-machine.ts` mirrors the
  transitions for labels and unit tests; only the SQL enforces them.
- **Optimistic version plus a row lock** rather than a queue. It is simple to reason about and enough for this scale; a
  double click or two tabs get a clear "changed in another session" conflict, and the technician's entries are kept.
- **Integer sen and half-open Malaysia ranges** avoid rounding and off-by-one errors. The hard part was Monday and
  midnight: UTC day buckets would put a job finished at 07:30 on a Monday in Malaysia (23:30 UTC on Sunday) in the
  previous week, so the boundaries are tested 1 ms either side of Malaysia midnight.
- **WhatsApp is a draft, not an auto-send.** The brief asks for a deep link with a pre-filled message. Seeded numbers are
  synthetic and could belong to a real subscriber, so for them, and whenever external WhatsApp is switched off, the link
  is shown and copyable without a phone number and the "Open WhatsApp draft" button stays disabled. Only an approved real
  number gets a link addressed to it. An opt-in Meta Cloud API send path is off by default. The live demo switches it on
  for the technician assignment message only: an admin confirms every send, and it can only reach one allowlisted test
  phone.
- **The model reads; code answers.** This keeps every answer checkable against the records and makes the fallback
  simple. The trade-off is that unusual phrasing outside the five intents gets a "not supported" answer, and the model's
  wording is limited to short answers a checker can verify.
- **Technician teams.** The brief has 40+ technician teams in five branches. Each team is one technician account (the
  team's phone, named after its lead); Ali, John, Bala and Yusoff are the brief's mock teams. Johor Bahru has no seeded
  team, so an order there stays New until one is added, and the form says so. Production would add `teams` and
  `team_members` tables and assign orders to a team.
- **Seed data is relative to the seed day,** so a fresh seed always has recent jobs. In a hosted copy the dates age, and
  "Today" and "Last week" depend on the day you look.
- **One app, no microservices.** A single Next.js project with server actions and a few route handlers over one Supabase
  project keeps the whole workflow readable in one repository, at the cost of a per-instance rate limiter and no
  separate worker for outbound messages.
- **Mobile web, not a native app.** The technician screens are built for a 390 px phone and checked at that width. There
  is no offline mode, so an upload needs a connection.
- **Payment is recorded, not processed.** A technician notes money already received, with an optional receipt. There is
  no card or bank integration.
- **Uploads** go straight to private storage, with type and size limits enforced in the browser and again by the database
  against the stored object. There is no malware scanning.
- **Scope choices:** five branches (Shah Alam, Kuala Lumpur, Penang, Johor Bahru, Ipoh), two all-branch demo accounts
  (admin and manager), one receipt per job, and no reject, cancel or reopen transition.

## Limitations and next steps

- **WhatsApp through Meta is send-only and narrow.**
  - Only the technician assignment message is sent live, and only to one allowlisted test phone. The customer Job Done
    message stays a draft and a deep link.
  - The sending number is borrowed from another project I run, a deliberate exception to the build pack's rule against
    connecting an existing production project. Its status webhooks go to that project's app, so this app receives no
    delivery receipts. The card stays at "Accepted by WhatsApp — awaiting delivery confirmation"; arrival is checked on
    the phone.
  - On 13 Dec Meta accepted the first live send, but it never arrived. A second send, 24 minutes later and after the
    test phone had messaged the business number, arrived. The likely cause is the payment method added that evening,
    which Meta says can take up to 24 hours to become active; until then, a send can be accepted and never delivered.
  - Every delivered template message is billed, including one inside the 24-hour customer-service window (Meta's
    pricing since 1 Oct 2026). On 12 Dec Meta rejected an earlier attempt with code `10` (paid-message account access).
  - The admin "WhatsApp Test" page (a one-time code, then a single reply to an allowlisted sender, used to rehearse
    Meta's signed webhooks) is off in Production and hidden from the menu. Email and SMS are not implemented.
- **Demo data ages:** see [HANDIN.md](HANDIN.md#state-of-the-live-demo) for what the live data contains and which
  questions it answers on which days.
- **First appointment counts as a reschedule:** setting a date on an order created without one is counted under
  Postpone / Reschedule (a separate event type needs a migration).
- **iPhone videos:** QuickTime (`.MOV`) is not accepted; MP4 or WebM only.
- **Same-technician reassignment** is blocked in the UI only.
- **Removed evidence** leaves its file in Storage (receipts are cleaned up).
- **Supervisor fallback:** a saved fallback assessment is reused for identical evidence until the evidence changes.
- **Phones on a local network:** test the technician flow through the live demo or an HTTPS address; plain-http LAN
  addresses lack `crypto.randomUUID`.
- **Operational hardening:** durable rate limiting (the current limiter is in memory per instance), structured logging
  and alerting, malware scanning (file signatures are checked in the browser only), tighter Storage policies, backups
  and retention, and a queue for outbound messages.
- **Service-role key at runtime:** used by the signed WhatsApp webhook and by saving supervisor assessments, server-side
  only. A narrower database role would be better.
- **Technician timeline:** a technician can read the order events of their own jobs, including a reschedule reason.
- **Not load-tested.** Concurrency is tested for completion, payment, start, review, close, alert acknowledgement and the
  last evidence slot, not under load. Accessibility and device coverage are limited to the automated 390 px and desktop
  checks.

## Self-assessment

### Which module was easiest?

Module 1, the admin order form. It is one form over one table, and the database already
generates the order number and checks the branch rules, so most of the work was validation and matching the brief's
field names.

### Which module was hardest?

Module 3, the WhatsApp notification, and getting the rules right underneath everything. The deep link itself was quick.
Making it safe took longer: the seeded numbers are synthetic but could belong to real people, so the link must never
address them. A real send through the Meta Cloud API took the longest, for this module and for the Module 1 bonus. Meta
first refused a Job Done message on 12 Dec (error code 10, the account's paid-messaging access). On 13 Dec it accepted a
technician assignment message that never arrived; the next one, sent after my phone had messaged the business number,
arrived. The other hard part was correctness: Malaysia-time week boundaries, and two taps or two tabs completing the
same job at once. Both are now covered by tests at the exact edges.

### What would I improve in a real production system?

- Technician teams as records (teams, members, team assignment) and dispatch by workload, for the 40+ field teams.
- Reject, cancel and reopen transitions.
- WhatsApp through the Meta API with an outbox, retries and delivery receipts, and an SMS fallback.
- Durable rate limiting, structured logs and alerts, malware scanning, tighter Storage policies and a narrower database
  role at runtime.
- Offline-tolerant uploads for poor signal, and iPhone video support.
- Follow-up questions in the AI window, with the same checks on every answer.

### How did I use AI tools while building this project?

I used AI coding tools throughout and reviewed what they produced. OpenCode built the first version from the documents
in `specs/` and the prompts kept in `docs/ai-build-pack/`. OpenAI Codex ran a requirements audit and built the optional
WhatsApp work. Claude Code did an independent review, the fixes with proof tests, the final pass on wording against the
brief, the checked AI wording step and these docs. I tested the WhatsApp link with my own number on a local copy. I am
responsible for the final code and can explain any part of it.

## Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes | Supabase API URL and public anon key. RLS stays authoritative. |
| `SUPABASE_SERVICE_ROLE_KEY` | Seed, tests, supervisor persistence, signed webhook | Server-only secret. Never prefix it with `NEXT_PUBLIC_`. |
| `SEED_USER_PASSWORD` | Seed and tests | Password for the six synthetic accounts; at least 12 characters. |
| `AI_PROVIDER`, `AWS_REGION`, `BEDROCK_MODEL_ID`, `VERCEL_AWS_ROLE_ARN` | Optional | See [Bedrock configuration](#bedrock-configuration). |
| `DEMO_ALLOW_EXTERNAL_WHATSAPP` | No | Defaults to `false`. Even when `true`, a seeded (synthetic) number never opens a chat. |
| `WHATSAPP_*` | No | Optional Meta Cloud API path (`WHATSAPP_LIVE_SEND_ENABLED` must be `true` and a recipient allowlist set). See `.env.example`. |
| `SUPABASE_ACCESS_TOKEN` | Hosted CLI only | Local use of the Supabase CLI against a linked project. Never committed. |

`.env.example` documents every variable. Real values belong only in `.env.local` or the hosting provider.

## Repository structure

```text
app/              Next.js routes: admin, technician, manager, login, api (AI, signed URLs, WhatsApp webhooks)
components/       Shared UI (primitives, navigation, order sections, supervisor card)
lib/              actions (server actions), ai (provider, intent, query service, wording checker, supervisor,
                  documents), auth, data, domain (dates, money, rank, state machine, labels), notifications,
                  queries, storage, supabase, validation
supabase/         migrations (schema, RLS, workflow and metric functions), seed.sql, config.toml
scripts/          seed.mjs, validate-migrations.mjs, test-integration.mjs
tests/            unit, integration (local Supabase), e2e (Playwright), global-setup.ts
public/samples/   A synthetic invoice for the document feature
specs/            ZIP only: the requirement and acceptance documents the build followed
docs/ai-build-pack/  ZIP only. Historical: the prompts and agent instructions used to drive the build
.github/          CI: static checks and unit tests, and a database-backed job on a throw-away local stack
```

The `specs/` and `docs/ai-build-pack/` folders are in the submitted ZIP but not in the public GitHub repository.
