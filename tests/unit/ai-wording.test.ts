import { describe, expect, it } from "vitest";
import { acceptWording, type WordingRequest } from "@/lib/ai/wording";
import { formatMyr } from "@/lib/domain/money";

/** The app's own amount text: "RM", a no-break space, then the amount. */
const RM_1240_50 = formatMyr(124050);

const count: WordingRequest = {
  kind: "completed_job_count",
  draft: "3 jobs were completed today.",
  facts: { period: "today", jobsCompleted: 3 },
  period: "today",
  requiredNumbers: [3],
  requiredText: [],
};

const amount: WordingRequest = {
  kind: "completed_job_amount",
  draft: `Completed jobs last week total ${RM_1240_50}.`,
  facts: { period: "last week", totalFinalAmount: RM_1240_50 },
  period: "last week",
  requiredNumbers: [],
  requiredText: [RM_1240_50],
};

const leader: WordingRequest = {
  kind: "top_technicians",
  draft: "Technician Bala completed the most jobs last week (5).",
  facts: { period: "last week", mostJobsCompleted: 5, technicians: ["Bala"] },
  period: "last week",
  requiredNumbers: [5],
  requiredText: ["Bala"],
};

const tie: WordingRequest = {
  kind: "top_technicians",
  draft: "Ali and John tied for the most jobs this week (2 each).",
  facts: { period: "this week", mostJobsCompleted: 2, technicians: ["Ali", "John"] },
  period: "this week",
  requiredNumbers: [2],
  requiredText: ["Ali", "John"],
  tie: true,
};

const customRange: WordingRequest = {
  kind: "completed_job_count",
  draft: "4 jobs were completed from 1 Dec 2026 to 7 Dec 2026.",
  facts: { period: "from 1 Dec 2026 to 7 Dec 2026", jobsCompleted: 4 },
  period: "from 1 Dec 2026 to 7 Dec 2026",
  requiredNumbers: [4],
  requiredText: [],
};

const customSeven: WordingRequest = {
  ...customRange,
  draft: "7 jobs were completed from 1 Dec 2026 to 7 Dec 2026.",
  facts: { period: "from 1 Dec 2026 to 7 Dec 2026", jobsCompleted: 7 },
  requiredNumbers: [7],
};

describe("acceptWording keeps a faithful rewording", () => {
  it.each([
    [count, "Today, 3 jobs were completed.", "Today, 3 jobs were completed."],
    [count, '"3 jobs have been completed today."', "3 jobs have been completed today."],
    [amount, "Completed jobs last week total RM1,240.50.", `Completed jobs last week total ${RM_1240_50}.`],
    [amount, "The jobs completed last week come to RM 1,240.50.", `The jobs completed last week come to ${RM_1240_50}.`],
    [leader, "Bala completed the most jobs last week, with 5.", "Bala completed the most jobs last week, with 5."],
    [leader, "Last week, Technician Bala led the team with 5 completed jobs.", "Last week, Technician Bala led the team with 5 completed jobs."],
    [tie, "Ali and John tied for the most completed jobs this week, with 2 each.", "Ali and John tied for the most completed jobs this week, with 2 each."],
    [customRange, "Between 1 Dec 2026 and 7 Dec 2026, 4 jobs were completed.", "Between 1 Dec 2026 and 7 Dec 2026, 4 jobs were completed."],
    [customSeven, "From 1 Dec 2026 to 7 Dec 2026, 7 jobs were completed.", "From 1 Dec 2026 to 7 Dec 2026, 7 jobs were completed."],
  ])("%#: %s", (request, reply, expected) => {
    expect(acceptWording(reply, request)).toBe(expected);
  });
});

describe("acceptWording rejects anything that is not the same facts", () => {
  it.each([
    ["no reply", count, null],
    ["an empty reply", count, ""],
    ["a different number", count, "Today, 4 jobs were completed."],
    ["the number in words", count, "Three jobs were completed today."],
    ["no number at all", count, "Jobs were completed today."],
    ["an estimate", count, "About 3 jobs were completed today."],
    ["a negation", count, "3 jobs were not completed today."],
    ["another period", count, "3 jobs were completed this week."],
    ["a second period", count, "Today, 3 jobs were completed this week."],
    ["no period", count, "3 jobs were completed."],
    ["a technician the draft does not name", count, "Ali completed 3 jobs today."],
    ["an order number", count, "3 jobs were completed today, including ORDER1234."],
    ["a link", count, "3 jobs were completed today, see www.example.com."],
    ["markdown", count, "**3 jobs** were completed today."],
    ["two lines", count, "3 jobs were completed today.\nAll done."],
    ["praise", count, "Great news: 3 jobs were completed today."],
    ["a comparison", count, "3 jobs were completed today, higher than usual."],
    ["no full stop", count, "3 jobs were completed today"],
    ["three sentences", count, "Today was busy. 3 jobs were completed today. That is all."],
    ["a leaderboard claim", count, "The most jobs, 3, were completed today."],
    ["a reply that is far too long", count, `3 jobs were completed today. ${"x".repeat(300)}.`],
    ["a JSON reply", count, '{"answer":"3 jobs were completed today."}'],
    ["a money-collected claim", amount, "The company earned RM1,240.50 from jobs completed last week."],
    ["a changed amount", amount, "Completed jobs last week total RM1,240.00."],
    ["a dropped amount", amount, "Jobs were completed last week."],
    ["a second leader", leader, "Bala and Ali completed the most jobs last week (5)."],
    ["a lost leader claim", leader, "Bala completed 5 jobs last week."],
    ["a tie that is not there", leader, "Bala tied for the most completed jobs last week, with 5."],
    ["a runner-up the draft does not name", leader, "Bala completed the most jobs last week (5), ahead of John."],
    ["a tie read as first and second", tie, "Ali completed the most jobs this week (2), followed by John (2)."],
    ["a dropped tied leader", tie, "Ali tied for the most completed jobs this week, with 2 each."],
    ["a missing end date", customRange, "4 jobs were completed from 1 Dec 2026."],
    ["a week name for a custom range", customRange, "4 jobs were completed in the week from 1 Dec 2026 to 7 Dec 2026."],
    ["a count taken from a date's digits", customSeven, "1 job was completed from 1 Dec 2026 to 7 Dec 2026."],
    ["a count left out behind the dates", customSeven, "Jobs were completed from 1 Dec 2026 to 7 Dec 2026."],
    ["a different date", customRange, "On 3 Dec 2026, jobs were completed."],
    ["a date inside a longer date", customRange, "4 jobs were completed from 11 Dec 2026 to 7 Dec 2026."],
    ["money brought in", amount, "Completed jobs last week brought in RM1,240.50."],
    ["money generated", amount, "Jobs completed last week generated RM1,240.50."],
    ["money made", amount, "Technicians made RM1,240.50 from jobs completed last week."],
    ["an unpaid claim", amount, "Completed jobs last week total RM1,240.50, all unpaid."],
    ["a billing claim", amount, "Completed jobs billed last week total RM1,240.50."],
    ["a negation with a curly apostrophe", count, "3 jobs were completed today; others weren’t."],
    ["a cannot", count, "3 jobs were completed today, and the rest cannot be counted."],
    ["another status", count, "3 jobs were completed and reviewed today."],
    ["a closed status", count, "3 jobs were completed and closed today."],
    ["a limit on the period", count, "3 jobs were completed today before noon."],
  ])("%s", (_name, request, reply) => {
    expect(acceptWording(reply as string | null, request as WordingRequest)).toBeNull();
  });
});
