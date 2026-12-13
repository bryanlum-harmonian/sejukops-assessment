import { describe, expect, it } from "vitest";
import { acceptWording, type WordingRequest } from "@/lib/ai/wording";
import { formatMyr } from "@/lib/domain/money";

// Replies an adversarial review found that the old word block-list accepted although they change
// the meaning of the code's answer. Each must now be rejected, so the code's own text is shown.

const RM = formatMyr(124050);

const count7: WordingRequest = {
  kind: "completed_job_count",
  draft: "7 jobs were completed this week.",
  facts: { period: "this week", jobsCompleted: 7 },
  period: "this week",
  requiredNumbers: [7],
  requiredText: [],
};
const count7Last: WordingRequest = {
  ...count7,
  draft: "7 jobs were completed last week.",
  facts: { period: "last week", jobsCompleted: 7 },
  period: "last week",
};
const count1Today: WordingRequest = {
  kind: "completed_job_count",
  draft: "1 job was completed today.",
  facts: { period: "today", jobsCompleted: 1 },
  period: "today",
  requiredNumbers: [1],
  requiredText: [],
};
const count2Today: WordingRequest = { ...count1Today, draft: "2 jobs were completed today.", requiredNumbers: [2] };
const range7: WordingRequest = {
  kind: "completed_job_count",
  draft: "7 jobs were completed from 1 Dec 2026 to 7 Dec 2026.",
  facts: { period: "from 1 Dec 2026 to 7 Dec 2026", jobsCompleted: 7 },
  period: "from 1 Dec 2026 to 7 Dec 2026",
  requiredNumbers: [7],
  requiredText: [],
};
const day11: WordingRequest = {
  kind: "completed_job_count",
  draft: "11 jobs were completed on 1 Dec 2026.",
  facts: { period: "on 1 Dec 2026", jobsCompleted: 11 },
  period: "on 1 Dec 2026",
  requiredNumbers: [11],
  requiredText: [],
};
const amount: WordingRequest = {
  kind: "completed_job_amount",
  draft: `Completed jobs this week total ${RM}.`,
  facts: { period: "this week", totalFinalAmount: RM },
  period: "this week",
  requiredNumbers: [],
  requiredText: [RM],
};
const amountRange: WordingRequest = {
  ...amount,
  draft: `Completed jobs from 1 Dec 2026 to 7 Dec 2026 total ${RM}.`,
  facts: { period: "from 1 Dec 2026 to 7 Dec 2026", totalFinalAmount: RM },
  period: "from 1 Dec 2026 to 7 Dec 2026",
};
const leader: WordingRequest = {
  kind: "top_technicians",
  draft: "Technician Bala completed the most jobs this week (5).",
  facts: { period: "this week", mostJobsCompleted: 5, technicians: ["Bala"] },
  period: "this week",
  requiredNumbers: [5],
  requiredText: ["Bala"],
  tie: false,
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
const tie3: WordingRequest = {
  ...tie,
  draft: "Ali, John and Bala tied for the most jobs this week (2 each).",
  facts: { period: "this week", mostJobsCompleted: 2, technicians: ["Ali", "John", "Bala"] },
  requiredText: ["Ali", "John", "Bala"],
};

describe("acceptWording rejects replies that change the meaning", () => {
  it.each([
    // A tie read as a combined total, a lost tie, a partial list or an invented rank.
    [tie, "Ali and John tied for the most completed jobs this week, with 2 between them."],
    [tie, "Ali tied for the most completed jobs this week (2 each), ahead of John."],
    [tie, "Ali edged John for the most completed jobs this week, with 2 each."],
    [tie, "Ali tied for the most completed jobs this week (2), with John next."],
    [tie, "Ali shared the lead this week with 2 jobs completed, and John came second."],
    [tie, "Ali and John were among those tied for the most completed jobs this week (2 each)."],
    [tie, "The trio of Ali and John tied for the most completed jobs this week, 2 each."],
    [tie3, "Ali and John tied for the most completed jobs this week (2 each), ahead of Bala."],
    [tie3, "Ali and John completed 2 jobs each this week, the most, with Bala trailing."],
    [tie3, "Ali and John tied for the most completed jobs this week (2 each)."],
    // A false tie, a demoted leader, or the count reused as a margin or a total.
    [leader, "Technician Bala completed the most jobs this week (5), level with another technician."],
    [leader, "Technician Bala was second-best this week with 5 jobs completed."],
    [leader, "Technician Bala completed the second-most jobs this week (5)."],
    [leader, "Technician Bala was near the top this week with 5 jobs completed."],
    [leader, "Technician Bala completed the most jobs this week, 5 ahead of the rest."],
    [leader, "Technician Bala completed the most jobs this week, a 5-job lead."],
    [leader, "Technician Bala completed all 5 jobs this week, the most."],
    [leader, "Technician Bala was the top performer this week with 5 jobs completed."],
    [leader, "Technician Bala outperformed everyone this week with the most completed jobs (5)."],
    [leader, "Technician Bala completed the most jobs in the company this week (5)."],
    [leader, "Technician Bala completed at most 5 jobs this week, the most of anyone."],
    // The count reused in another role.
    [count7, "This week, 7 technicians completed jobs."],
    [count7, "This week, jobs were completed for 7 clients."],
    [count7, "This week, technicians completed 7 jobs apiece."],
    [count2Today, "Today, 2 jobs were completed by 2 technicians."],
    // The period changed, widened or narrowed.
    [count7Last, "In the last week, 7 jobs were completed."],
    [count7Last, "During the last week, 7 jobs were completed."],
    [count7Last, "7 jobs were completed outside last week."],
    [count7, "7 jobs were completed this week and last."],
    [count7, "7 jobs were completed prior to this week."],
    [count7, "7 jobs were completed this week, all by 7pm."],
    [count1Today, "1 job was completed today, at 1pm."],
    [range7, "7 jobs were completed on 1 Dec 2026 and 7 Dec 2026."],
    [range7, "7 jobs were completed on 1 Dec 2026 or 7 Dec 2026."],
    [day11, "11 jobs were completed on 1 Dec 2026 and 11 Dec."],
    [amountRange, `Completed jobs from 1 Dec 2026 to 7 Dec 2026 total ${RM}, all on 7 Dec 2026.`],
    // A scope the records do not state.
    [count7, "7 jobs were completed company-wide this week."],
    [count7, "7 jobs were completed this week across the whole company."],
    [count7, "7 jobs were completed nationwide this week."],
    [count7, "7 jobs were completed this week across all locations."],
    // Another status, bounds, estimates, sentiment and causes.
    [count7, "This week, 7 completed jobs were reopened."],
    [count7, "7 jobs were wrongly marked completed this week."],
    [count7, "7 jobs were completed and verified this week."],
    [count7, "7 jobs were completed this week, awaiting inspection."],
    [count7, "This week, in excess of 7 jobs were completed."],
    [count7, "This week, upwards of 7 jobs were completed."],
    [count7, "This week, north of 7 jobs were completed."],
    [count7, "This week, close to 7 jobs were completed."],
    [count7, "This week, up to 7 jobs were completed."],
    [count7, "This week, an estimated 7 jobs were completed."],
    [count7, "This week, some 7 jobs were completed."],
    [count7, "This week, sadly, 7 jobs were completed."],
    [count7, "This week, luckily, 7 jobs were completed."],
    [count7, "This week, a healthy 7 jobs were completed."],
    [count7, "7 jobs were completed this week amid heavy rain."],
    [count7, "7 jobs were completed this week, as staff were on leave."],
    // Number formats that state another value.
    [count7, "This week, 7K jobs were completed."],
    [count7, "This week, 7 jobs were completed, plus ２ others."],
    [count7, "This week, -7 jobs were completed."],
    [count7, "This week, 7.0 jobs were completed."],
    [count7, "This week, 07 jobs were completed."],
    // What the amount is said to be, and money claims.
    [amount, `Completed jobs this week came to ${RM} apiece.`],
    [amount, `The biggest completed job this week was ${RM}.`],
    [amount, `Completed jobs this week total ${RM} plus extras.`],
    [amount, `Completed jobs this week total ${RM}k.`],
    [amount, `Completed jobs this week total ${RM}, all settled.`],
    [amount, `Jobs completed this week are bringing in ${RM}.`],
    [amount, `The business is making ${RM} from jobs completed this week.`],
    [amount, `The value of a completed job this week was ${RM}.`],
    [amount, `Completed jobs this week total up to ${RM}.`],
  ])("%#: %s", (request, reply) => {
    expect(acceptWording(reply, request as WordingRequest)).toBeNull();
  });
});

describe("acceptWording still keeps a faithful rewording", () => {
  it.each([
    [count7, "This week, 7 jobs were completed."],
    [count7, "7 jobs were completed this week."],
    [count7, "A total of 7 jobs were completed this week."],
    [count7, "In total, 7 jobs have been completed this week."],
    [count7, "The team completed 7 jobs this week."],
    [count1Today, "Today, 1 job was completed."],
    [range7, "From 1 Dec 2026 to 7 Dec 2026, 7 jobs were completed."],
    [range7, "Between 1 Dec 2026 and 7 Dec 2026, 7 jobs were completed."],
    [day11, "On 1 Dec 2026, 11 jobs were completed."],
    [amount, `Completed jobs this week total ${RM}.`],
    [amount, `This week, completed jobs came to ${RM}.`],
    [amount, "The final amount of jobs completed this week is RM1,240.50."],
    [leader, "Technician Bala completed the most jobs this week (5)."],
    [leader, "This week, Technician Bala completed the most jobs, with 5."],
    [leader, "Technician Bala was the top technician this week with 5 completed jobs."],
    [tie, "Ali and John tied for the most completed jobs this week (2 each)."],
    [tie, "This week, Ali and John both completed the most jobs, with 2 each."],
    [tie3, "Ali, John and Bala tied for the most completed jobs this week, with 2 each."],
  ])("%#: %s", (request, reply) => {
    expect(acceptWording(reply, request as WordingRequest)).not.toBeNull();
  });
});
