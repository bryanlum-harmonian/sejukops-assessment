# Progress checkpoint

State of the build on 13 December 2026. This replaces the long phase-by-phase log kept during development; that log is
not part of this submission. Everything here can be re-checked with the commands in the README.

## Built

- **Module 1, admin order form:** create, assign and reschedule orders; the database generates `ORDER####`; choosing a
  technician fills in the branch; the Order summary is read back from the saved record; branch-scoped lists with bounded
  filters. Bonus: the technician's WhatsApp assignment message, with a deep link, and an admin-confirmed live send through
  the Meta Cloud API to one allowlisted test phone (a send on 13 Dec arrived).
- **Module 2, technician portal:** start a job, up to six evidence files plus one receipt, extra charges, an automatic
  final amount, optional payment, and Job Done in one transaction. The next step is at the top of the page on a phone.
- **Module 3, WhatsApp:** the Job Done message from the brief is stored on completion and shown with a `wa.me` deep link
  (message pre-filled) and Copy buttons. Seeded numbers are synthetic, so their link names no phone number and nothing
  opens or sends. The customer message is not sent through Meta.
- **Manager workflow:** review queue with completion alerts, evidence preview through signed links, approve and close, an
  audit timeline, and acknowledgement of supervisor alerts.
- **Bonus KPI dashboard:** Today, this week, last week and a custom range up to 90 days in Malaysia time; Jobs Completed,
  Total Amount and Postpone / Reschedule; trends and a ranked leaderboard.
- **AI:** a manager-only query window with five allowlisted question types, answers in the brief's format, a labelled
  rule-based fallback, and checked AI wording for three short answers; supervisor alerts ("Final amount much higher than
  quoted price", "Job done but no photos uploaded") with an optional written explanation; document extraction into an
  editable preview; a workload insight that compares each technician with the team average.

## Verified on 13 December 2026

Run on Windows against a fresh local Supabase stack (`db reset`, then `npm run db:seed`).

| Check | Result |
|---|---|
| `npm run typecheck`, `npm run lint`, `npm run validate:migrations` | pass |
| `npm test` with the local stack configured | 31 files, 462 tests passed, 0 skipped (362 unit, 100 database-backed) |
| Unit tests under three time zones (Malaysia, UTC, Los Angeles) | pass |
| `npm run build` | pass |
| `npm run test:e2e` against a production build on the local stack | 24 passed, 8 expected skips |
| Row lock removed from `lock_order` on a local database | all four concurrency tests failed; they passed again after it was restored |
| The two old evidence bugs put back in a build, one at a time | the six-photo browser test failed on each (at the fourth photo, and at the second listed photo) and passed again once restored |

## Defects found and fixed during the final review

Found in the review on 12 and 13 December:

- The sixth-photo counter counted finished uploads twice, so a fourth single-photo upload was refused.
- Schedule fields were read in the browser's time zone, which moved a re-saved job by eight hours; they now always use
  Malaysia time.
- The WhatsApp link was never visible for seeded numbers, and the brief's first AI question answered "Ali completed 0 jobs".
- A phone number written in local format (`0120000012`) escaped the synthetic-number check; it is now checked after
  normalisation, and the link shown for demo numbers no longer contains the phone number.
- Acknowledging an alert twice at once wrote two audit events; fixed by migration `20261213100000`.
- The leaderboard said ties share a rank but showed no rank; the technician job list was unbounded.

Found in the final pass on the evening of 13 December:

- The create-order form opened on the first branch in the list, so an all-branch admin did not see Ali; choosing a
  technician now sets the branch.
- The technician's Job Done confirmation disappeared on a reload; it is now read from the database.
- On a phone, Start job and the completion form sat below the evidence and the timeline; the next step now comes first.
- The AI answers did not follow the brief's format, and the overload answer did not compare jobs completed with the team
  average; both now do.
- The rule-based parser dropped the technician in "Which…" and "Who…" questions, and read "completed by Ali last week" as
  a technician named "Ali last week".
- Reassigning the same technician wrote a duplicate event and notification; `?status=constructor` crashed the Orders
  page; a dropped connection lost the technician's entries; technicians saw "Created by Unknown"; the unread alert count
  stopped at 10; API calls without a session got the login page instead of a 401 response; `?next=` was ignored after
  sign-in.
- Screen labels now use the brief's words (Order No, Final Amount, KPI Dashboard, Jobs Completed, Total Amount,
  Postpone / Reschedule, and the two supervisor alert names).
- A multi-line address would have been rejected by Meta as a WhatsApp template value (error `132018`). Template values
  are now sent on one line (`tests/unit/whatsapp-template-params.test.ts`); the saved order is unchanged.

Found in the review of the final diff:

- A technician name written with 's ("Ali's jobs") was rejected, and "has Ali completed" or "did Ali do" lost the
  name. A count for one named technician ("How many jobs for Ali this week?") now gets that technician's job list. A
  value for one technician, a branch or service filter, two technicians or "everyone except Ali" gets a clarification
  or is declined, never a total for everyone. A model reading that names someone the question does not mention is set
  aside and labelled.
- Lower-case names ("how many jobs for ali"), Title Case questions, greetings ("Hi, May I know…") and filler words
  ("Ali already", "too many jobs to do") were misread, and "the week before last" was answered as this week. They are
  now read correctly, and the last one asks for a supported period.
- A last adversarial pass found more wrong answers, now fixed: "How many jobs are still pending today?" and "...were
  cancelled this week?" got the completed count; "not counting Ali's jobs" got Ali's list; "yday", "on Fri" and "the
  5th" were answered for this week; Malay periods ("minggu lepas") were ignored; and a pasted no-break space inside
  "last week" was refused. Each now gets the right answer or a clarification, except that the live AI can read the
  "pending" question as the workload insight, which shows active jobs rather than a pending count.
- The wording checker refused listed words, so a reply could add a claim in words the list did not have. It now allows
  only a short list of plain words for each answer type, and checks the period, where each number stands and each top
  technician's name; `tests/unit/ai-wording-attacks.test.ts` holds 70 replies written to get past it. It had also
  counted the digits of a custom range's dates as stated numbers, so "1 job" could pass for 7 jobs.
- The supervisor card said "a photo is attached" on every job without an alert, which was false for seeded jobs: the
  seed skipped the no-photo alert. Its no-photo text said "No photos or files" when a receipt was attached, its summary
  said acknowledged alerts still needed review, and it asked for a button that closed jobs do not show. The dashboard's
  period field kept the old choice after "View last week", and `next=/manager` after sign-in led to a missing page.

## Known gaps

See the README, "Limitations and next steps". The main ones: WhatsApp through Meta is send-only, to one allowlisted test
phone, with no delivery receipts; there is no reject, cancel or reopen transition; rate limiting is in memory per
instance; the load behaviour is untested.

## Next steps

Durable rate limiting and structured logging, a reject and reopen path, technician teams as records, paginated history, a
narrower runtime database role, and an email or SMS fallback for customer messages.
