import { callRpc } from "../data/rpc";
import { requireProfile } from "../auth/session";
import { DomainError } from "../domain/types";
import {
  formatMalaysiaDate,
  formatMalaysiaDateTime,
  resolveCustomDateRange,
  resolveDateRange,
  type DateRange,
  type LocalDateInput,
} from "../domain/dates";
import { formatMyr } from "../domain/money";
import type { Intent } from "../validation/schemas";
import type { WorkloadInsightRow } from "../supabase/database.types";
import { classifyWithModel, MODEL_BUDGET_MS, wordWithModel, type AiMode } from "./provider";
import { acceptWording, type WordingRequest } from "./wording";
import {
  isUnsafeQuestion,
  parseDeterministicIntent,
  parsePeriod,
  cleanTechnicianName,
  isUsableTechnicianName,
  nameJoinedToAnother,
  questionNamesTechnician,
} from "./intent";

/**
 * Controlled retrieval pipeline:
 * question -> allowlisted intent -> server-resolved scope/dates ->
 * prewritten read-only RPCs (SECURITY DEFINER functions that check the
 * manager role and branch scope themselves) -> canonical result rendered
 * using an approved response format. For the three short answers (count,
 * value, top technician) the model may then reword the code's draft; the
 * reply is shown only if acceptWording() finds the same facts and nothing new.
 */

/** Who wrote the answer text: code from the rows, or the model's checked rewording of it. */
export type AnswerWording = "system" | "ai_checked";

export interface AiQueryResult {
  mode: AiMode;
  intent: Intent["type"];
  answer: string;
  wording: AnswerWording;
  data: Record<string, unknown>;
  period: {
    label: string;
    start: string;
    endExclusive: string;
    timezone: string;
  };
  scope: { label: string };
  source: "System service records";
}

const DETAIL_LIMIT = 20;
/** The workload RPC's maximum. The team-average comparison needs every technician in scope. */
const WORKLOAD_LIMIT = 50;
/** Below this much model time left, the wording step is skipped and the draft is shown. */
const MIN_WORDING_MS = 1_500;

function toLocalInput(isoDate: string): LocalDateInput {
  const [year, month, day] = isoDate.split("-").map(Number);
  return { year, month, day };
}

function resolveIntentPeriod(
  period: Extract<Intent, { period: unknown }>["period"]
): DateRange {
  if (period.kind === "custom") {
    return resolveCustomDateRange(toLocalInput(period.startDate), toLocalInput(period.endDate));
  }
  return resolveDateRange(period.kind);
}

function scopeLabel(profile: { allBranches: boolean; branchId: string | null }, branchName?: string | null) {
  if (branchName) return branchName;
  if (profile.allBranches) return "All branches";
  return "Your branch";
}

/** The scope label as it reads inside a sentence ("any branch", "the Penang branch"). */
function scopeInSentence(label: string): string {
  if (label === "All branches") return "any branch";
  if (label === "Your branch") return "your branch";
  return `the ${label} branch`;
}

/** "today", "this week", "last week", "on 1 Dec 2026" or "from 1 Dec 2026 to 7 Dec 2026". */
export function periodPhrase(range: DateRange): string {
  if (range.kind === "today") return "today";
  if (range.kind === "this_week") return "this week";
  if (range.kind === "last_week") return "last week";
  const first = formatMalaysiaDate(range.startUtc);
  const last = formatMalaysiaDate(new Date(Date.parse(range.endExclusiveUtc) - 1).toISOString());
  return first === last ? `on ${first}` : `from ${first} to ${last}`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function jobsText(count: number): string {
  return count === 1 ? "1 job" : `${count} jobs`;
}

/** ["Ali"] -> "Ali"; ["Ali", "John", "Bala"] -> "Ali, John and Bala". */
function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** At most one decimal place: 2.75 -> "2.8", 2 -> "2". */
function formatAverage(value: number): string {
  return String(Math.round(value * 10) / 10);
}

export async function runControlledQuery(params: {
  question: string;
  context?: {
    period?: "today" | "this_week" | "last_week" | "custom";
    startDate?: string;
    endDate?: string;
    branchId?: string;
  };
}): Promise<AiQueryResult> {
  const profile = await requireProfile("manager");

  const requestedBranchId = params.context?.branchId ?? null;
  if (requestedBranchId && !profile.allBranches && profile.branchId !== requestedBranchId) {
    throw new DomainError("FORBIDDEN", "That branch is outside your scope.");
  }
  const branchId = requestedBranchId ?? (profile.allBranches ? null : profile.branchId);

  // One plain space between words: a pasted no-break space, tab or line break inside "last week"
  // or between a name and a verb must not change how the question is read.
  const question = params.question.replace(/\s+/g, " ").trim();

  // Reject unsafe requests before any model call. The deterministic guard is
  // authoritative and identical in model and fallback modes.
  if (isUnsafeQuestion(question)) {
    return unsupportedResult(
      "I can only answer read-only operational questions about job records and workload.",
      "system_fallback"
    );
  }

  // Resolve the requested period before calling any model or querying data.
  const questionPeriod = parsePeriod(question);
  if (!questionPeriod.ok) {
    return clarificationResult(questionPeriod.reason, "system_fallback");
  }
  let requestedPeriod = questionPeriod.period;
  const context = params.context;
  if (!questionPeriod.explicit && context?.period) {
    if (context.period === "custom") {
      if (!context.startDate || !context.endDate) {
        return clarificationResult("Choose both start and end dates for a custom range.", "system_fallback");
      }
      requestedPeriod = { kind: "custom", startDate: context.startDate, endDate: context.endDate };
    } else {
      requestedPeriod = { kind: context.period };
    }
  }

  let range: DateRange;
  try {
    range = resolveIntentPeriod(requestedPeriod);
  } catch (error) {
    return clarificationResult(
      error instanceof Error ? error.message : "The requested date range is not allowed.",
      "system_fallback"
    );
  }

  const modelDeadline = Date.now() + MODEL_BUDGET_MS;
  const modelResult = await classifyWithModel(question);
  let modelIntent = modelResult.ok ? modelResult.intent : undefined;
  // The model may only name a technician the user actually typed. Otherwise its
  // reading is set aside, the rule-based parser decides, and the answer says so.
  let modelOverruled = false;
  if (modelIntent?.type === "completed_jobs_by_technician") {
    // "Technician Ali", "Ali's" and "Ali last week" are all the name "Ali".
    const name = cleanTechnicianName(modelIntent.technicianName);
    if (isUsableTechnicianName(name) && questionNamesTechnician(question, name)) {
      modelIntent = { ...modelIntent, technicianName: name };
    } else {
      modelIntent = undefined;
      modelOverruled = true;
    }
  }
  let intent = modelIntent ?? parseDeterministicIntent(question);
  const mode: AiMode = modelIntent ? "ai" : modelOverruled ? "system_override" : "system_fallback";

  // No answer can leave someone out ("everyone except Ali"), so such a question is not guessed at.
  if (intent.type !== "clarification" && intent.type !== "unsupported" && EXCLUSION_WORDS.test(question)) {
    return clarificationResult(EXCLUSION_REASON, mode);
  }
  // Every answer except the workload insight counts completed jobs. A question about open,
  // pending, cancelled or unfinished jobs must not get the completed figure as if it answered it.
  if (
    intent.type !== "clarification" &&
    intent.type !== "unsupported" &&
    intent.type !== "workload_insight" &&
    OTHER_STATUS_WORDS.test(question)
  ) {
    return clarificationResult(OTHER_STATUS_REASON, mode);
  }

  if (intent.type === "completed_job_count" || intent.type === "completed_job_amount") {
    // A count or value covers everyone in scope. Before answering one, check the question against
    // the real technician and branch lists: a count for one technician becomes that technician's
    // job list, and anything these answers cannot be split by gets a clarification.
    const filter = await namedFilterIn(question);
    if (filter?.kind === "technician" && filter.names.length === 1 && intent.type === "completed_job_count") {
      intent = { type: "completed_jobs_by_technician", technicianName: filter.names[0], period: intent.period };
    } else if (filter) {
      return clarificationResult(filterReason(filter), mode);
    }
  }
  if (intent.type === "completed_jobs_by_technician" && nameJoinedToAnother(question, intent.technicianName)) {
    // "Ali and John": an answer for Ali alone would quietly drop John.
    const filter = await namedFilterIn(question);
    if (filter?.kind === "technician" && filter.names.length > 1) {
      return clarificationResult(filterReason(filter), mode);
    }
  }
  if (
    modelOverruled &&
    (intent.type === "completed_job_count" ||
      intent.type === "completed_job_amount" ||
      intent.type === "unsupported")
  ) {
    // The model read a question about one technician. An answer for everyone in scope could
    // hide that the name was not understood, so ask for the name instead.
    intent = {
      type: "clarification",
      reason:
        'Which technician do you mean? Type the name as it appears in the system, for example "What jobs did technician Ali complete last week?".',
    };
  }

  if (intent.type === "unsupported") {
    return unsupportedResult(
      modelIntent ? "That question is outside the supported operations queries. Try one of the examples." : intent.reason,
      mode
    );
  }
  if (intent.type === "clarification") {
    return clarificationResult(
      modelIntent ? "Please clarify the metric or technician you want to ask about." : intent.reason,
      mode
    );
  }

  const branchName = branchId
    ? await callRpc("list_scoped_branches", {}).then(
        (rows) => rows.find((branch) => branch.id === branchId)?.name ?? null
      ).catch(() => null)
    : null;
  const scope = { label: scopeLabel(profile, branchName) };
  const period = {
    label: range.label,
    start: range.startUtc,
    endExclusive: range.endExclusiveUtc,
    timezone: range.timezone,
  };
  // Answers follow the brief's wording ("Technician Ali completed 3 jobs last week:").
  // The scope and the exact Malaysia-time range are shown beside the answer, not in it.
  const when = periodPhrase(range);
  const periodFirst = Boolean(modelIntent) && modelResult.answerFormat === "period_first";
  /** `answerFirst` ends with the period; `periodFirstText` is the same sentence without it. */
  const phrase = (answerFirst: string, periodFirstText: string) =>
    periodFirst ? `${capitalize(when)}, ${periodFirstText}` : answerFirst;
  /**
   * The model may reword a short draft only after it understood the question, and only within
   * the time left from the shared model budget. Any failed check keeps the draft.
   */
  const reword = async (
    request: Omit<WordingRequest, "period">
  ): Promise<{ text: string; wording: AnswerWording }> => {
    const keep = { text: request.draft, wording: "system" as const };
    if (mode !== "ai") return keep;
    const remaining = modelDeadline - Date.now();
    if (remaining < MIN_WORDING_MS) return keep;
    const full: WordingRequest = { ...request, period: when };
    const accepted = acceptWording(await wordWithModel(full, remaining), full);
    return accepted ? { text: accepted, wording: "ai_checked" } : keep;
  };

  // 2) Dispatch only the allowlisted prewritten RPCs.
  if (intent.type === "completed_jobs_by_technician") {
    const matches = await callRpc("ai_resolve_technician", {
      p_name: intent.technicianName,
      p_branch_id: branchId,
    });
    if (matches.length === 0) {
      return {
        mode,
        intent: intent.type,
        answer: `No active technician named "${intent.technicianName}" was found in ${scopeInSentence(scope.label)}.`,
        wording: "system",
        data: { count: 0, jobs: [], shown: 0, truncated: false, technicianNotFound: true },
        period,
        scope,
        source: "System service records",
      };
    }
    if (matches.length > 1) {
      return clarificationResult(
        `More than one technician matches "${intent.technicianName}". Please ask with the full display name.`,
        mode
      );
    }
    const tech = matches[0];
    const [row] = await callRpc("ai_completed_jobs", {
      p_start: range.startUtc,
      p_end: range.endExclusiveUtc,
      p_technician_id: tech.id,
      p_branch_id: branchId,
      p_limit: DETAIL_LIMIT,
    });
    const count = Number(row?.total_count ?? 0);
    const jobs = row?.jobs ?? [];
    const who = `Technician ${tech.display_name}`;
    const headline =
      count === 0
        ? phrase(`${who} completed no jobs ${when}.`, `${who} completed no jobs.`)
        : phrase(`${who} completed ${jobsText(count)} ${when}:`, `${who} completed ${jobsText(count)}:`);
    const lines = jobs.map((job) => `${job.orderNo} – ${job.serviceType}`);
    if (count > jobs.length && jobs.length > 0) lines.push(`…and ${count - jobs.length} more.`);
    return {
      mode,
      intent: intent.type,
      answer: [headline, ...lines].join("\n"),
      // Record lists keep the brief's format exactly and are never reworded.
      wording: "system",
      data: {
        count,
        jobs,
        shown: jobs.length,
        truncated: Boolean(row?.truncated),
        technicianName: tech.display_name,
      },
      period,
      scope,
      source: "System service records",
    };
  }

  if (intent.type === "workload_insight") {
    const rows = (await callRpc("ai_workload_insight", {
      p_start: range.startUtc,
      p_end: range.endExclusiveUtc,
      p_branch_id: branchId,
      p_limit: WORKLOAD_LIMIT,
    })) as WorkloadInsightRow[];
    const flagged = rows.filter((row) => row.potential_overload);
    const sampleSize = Number(rows[0]?.technician_count ?? 0);
    const mean = Number(rows[0]?.team_mean_active ?? 0);
    const threshold = Number(rows[0]?.threshold_multiplier ?? 1.5);
    const minActive = Number(rows[0]?.min_active_jobs ?? 3);
    const truncated = sampleSize > rows.length;
    // The brief's insight: compare each technician's completed jobs in the period with
    // the team average, using the same rule as the active-jobs signal. It needs every
    // technician in scope, so it is skipped when the row list was cut short.
    const totalCompleted = rows.reduce((sum, row) => sum + Number(row.completed_jobs), 0);
    const teamAverageCompleted = !truncated && sampleSize > 0 ? totalCompleted / sampleSize : null;
    const highCompleters =
      teamAverageCompleted === null
        ? []
        : rows.filter(
            (row) =>
              Number(row.completed_jobs) >= minActive &&
              Number(row.completed_jobs) > threshold * teamAverageCompleted
          );
    const ongoing = range.kind === "today" || range.kind === "this_week";
    const completedText =
      teamAverageCompleted === null
        ? ""
        : highCompleters.length > 0
          ? highCompleters
              .map(
                (row) =>
                  `Technician ${row.technician_name} completed ${jobsText(Number(row.completed_jobs))} ${when}, which is significantly higher than the team average of ${formatAverage(teamAverageCompleted)}.`
              )
              .join(" ")
          : totalCompleted === 0
            ? `No jobs ${ongoing ? "have been" : "were"} completed ${when}${ongoing ? " yet" : ""}.`
            : `No technician completed significantly more jobs ${when} than the team average of ${formatAverage(teamAverageCompleted)}.`;
    const activeText =
      flagged.length > 0
        ? flagged
            .map(
              (row) =>
                `Technician ${row.technician_name} has ${jobsText(Number(row.active_jobs)).replace("job", "active job")} right now (assigned or in progress), against a team average of ${formatAverage(mean)}.`
            )
            .join(" ")
        : `No technician has an unusually high number of active jobs right now (team average ${formatAverage(mean)}).`;
    const ruleText = `A technician stands out with at least ${minActive} jobs and more than ${threshold}× the team average.`;
    const answer =
      sampleSize === 0
        ? `No active technicians were found in ${scopeInSentence(scope.label)}. No workload signal can be calculated.`
        : [
            completedText,
            activeText,
            `${ruleText} This is a possible workload signal for manager review, not a performance judgment.`,
          ]
            .filter(Boolean)
            .join("\n");
    return {
      mode,
      intent: intent.type,
      // Keep workload assertions deterministic; model output must not turn an
      // operational review signal into a personnel/performance judgment.
      answer,
      wording: "system",
      data: {
        rows,
        shown: rows.length,
        technicianCount: sampleSize,
        truncated,
        flaggedCount: flagged.length,
        teamAverageCompleted,
        highCompleterCount: highCompleters.length,
        sampleSize,
        teamMeanActive: mean,
        thresholdMultiplier: threshold,
        minActiveJobs: minActive,
      },
      period,
      scope,
      source: "System service records",
    };
  }

  if (intent.type === "top_technicians") {
    const [row] = await callRpc("ai_top_technicians", {
      p_start: range.startUtc,
      p_end: range.endExclusiveUtc,
      p_branch_id: branchId,
      p_limit: DETAIL_LIMIT,
    });
    const total = Number(row?.total_completed ?? 0);
    const leaders = row?.leaders ?? [];
    const best = Number(leaders[0]?.jobsCompleted ?? 0);
    const leaderNames = joinNames(leaders.map((l) => l.technicianName));
    const draft =
      total === 0 || leaders.length === 0
        ? phrase(
            `No jobs were completed ${when}, so there is no top technician.`,
            "no jobs were completed, so there is no top technician."
          )
        : leaders.length === 1
          ? phrase(
              `Technician ${leaderNames} completed the most jobs ${when} (${best}).`,
              `Technician ${leaderNames} completed the most jobs (${best}).`
            )
          : phrase(
              `${leaderNames} tied for the most jobs ${when} (${best} each).`,
              `${leaderNames} tied for the most jobs (${best} each).`
            );
    const worded =
      total === 0 || leaders.length === 0
        ? { text: draft, wording: "system" as const }
        : await reword({
            kind: "top_technicians",
            draft,
            facts: {
              period: when,
              mostJobsCompleted: best,
              technicians: leaders.map((l) => l.technicianName),
            },
            requiredNumbers: [best],
            requiredText: leaders.map((l) => l.technicianName),
            tie: leaders.length > 1,
          });
    return {
      mode,
      intent: intent.type,
      answer: worded.text,
      wording: worded.wording,
      data: { totalCompleted: total, leaders, rows: row?.rows ?? [], shown: row?.rows?.length ?? 0 },
      period,
      scope,
      source: "System service records",
    };
  }

  const [countRow] = await Promise.all([
    intent.type === "completed_job_amount"
      ? callRpc("metric_completed_amount_sen", {
          p_start: range.startUtc,
          p_end: range.endExclusiveUtc,
          p_branch_id: branchId,
        })
      : callRpc("metric_completed_jobs", {
          p_start: range.startUtc,
          p_end: range.endExclusiveUtc,
          p_branch_id: branchId,
        }),
  ]);

  if (intent.type === "completed_job_amount") {
    const total = Number(countRow);
    const formatted = formatMyr(total);
    const draft = phrase(`Completed jobs ${when} total ${formatted}.`, `completed jobs total ${formatted}.`);
    const worded =
      total > 0
        ? await reword({
            kind: "completed_job_amount",
            draft,
            facts: { period: when, totalFinalAmount: formatted },
            requiredNumbers: [],
            requiredText: [formatted],
          })
        : { text: draft, wording: "system" as const };
    return {
      mode,
      intent: intent.type,
      // The fixed note is added by code, so it is always there.
      answer: `${worded.text} Collected payments are tracked separately.`,
      wording: worded.wording,
      data: { totalAmountSen: total, formatted },
      period,
      scope,
      source: "System service records",
    };
  }

  const count = Number(countRow);
  const draft =
    count === 0
      ? phrase(`No jobs were completed ${when}.`, "no jobs were completed.")
      : phrase(
          `${jobsText(count)} ${count === 1 ? "was" : "were"} completed ${when}.`,
          `${jobsText(count)} ${count === 1 ? "was" : "were"} completed.`
        );
  const worded =
    count > 0
      ? await reword({
          kind: "completed_job_count",
          draft,
          facts: { period: when, jobsCompleted: count },
          requiredNumbers: [count],
          requiredText: [],
        })
      : { text: draft, wording: "system" as const };
  return {
    mode,
    intent: intent.type,
    answer: worded.text,
    wording: worded.wording,
    data: { count },
    period,
    scope,
    source: "System service records",
  };
}

const EXCLUSION_WORDS =
  /\b(?:except|excluding|exclude|other than|apart from|aside from|besides|but not|not counting|not including|without|minus|leaving out|leave out)\b/i;
const EXCLUSION_REASON =
  'Answers cannot leave anyone or anything out (for example "except Ali" or "without Ali\'s jobs"). Ask about one technician, for example "What jobs did technician Ali complete last week?", or about everyone in your branches.';

/** Job states other than completed, and negations ("not completed", "haven't finished"). */
const OTHER_STATUS_WORDS =
  /\b(?:not|never|incomplete|uncompleted|unfinished|cancel\w*|pending|in progress|ongoing|open|outstanding|scheduled|assigned|unassigned|reopen\w*|postpon\w*|reschedul\w*|late|overdue|delayed|waiting|remaining|left|upcoming|new|created|booked)\b|n['’]t\b/i;
const OTHER_STATUS_REASON =
  'Answers here cover completed jobs only, so they cannot count open, assigned, pending, cancelled or unfinished jobs. For active jobs per technician, ask "Which technician might be overloaded this week?".';

/** Service words a count or value cannot be split by. */
const SERVICE_WORDS =
  /\b(?:cleaning|clean|repairs?|repaired|installations?|install(?:s|ed)?|inspections?|gas|refills?|servicing|maintenance)\b/i;

type NamedFilter =
  | { kind: "technician"; names: string[] }
  | { kind: "branch"; name: string }
  | { kind: "service"; name: string };

/**
 * The technicians, the branch or the service a count or value question names, if any. Names are
 * matched against the manager's own technician and branch lists, so "ali", "Ali's" and "ALI"
 * all count, while capitalised ordinary words ("Hi", "May I know") do not.
 */
async function namedFilterIn(question: string): Promise<NamedFilter | null> {
  const [technicianRows, branchRows] = await Promise.all([
    callRpc("list_technicians", {}),
    callRpc("list_scoped_branches", {}),
  ]);
  const technicians = Array.isArray(technicianRows) ? technicianRows : [];
  const branches = Array.isArray(branchRows) ? branchRows : [];
  const named = [
    ...new Set(
      technicians
        .map((row) => row.display_name)
        .filter((name): name is string => Boolean(name) && questionNamesTechnician(question, name))
    ),
  ];
  // "Mohd Ali" also contains "Ali": keep only the longest names that match.
  const longest = named.filter(
    (name) => !named.some((other) => other !== name && other.toLowerCase().includes(name.toLowerCase()))
  );
  if (longest.length > 0) return { kind: "technician", names: longest };
  const branch = branches.find(
    (row) =>
      Boolean(row.name) &&
      (questionNamesTechnician(question, row.name) ||
        (row.name.toLowerCase() === "kuala lumpur" && /\bkl\b/i.test(question)))
  );
  // A manager of one branch asking about that branch gets the same answer either way.
  if (branch && branches.length > 1) return { kind: "branch", name: branch.name };
  const service = question.match(SERVICE_WORDS)?.[0];
  return service ? { kind: "service", name: service } : null;
}

function filterReason(filter: NamedFilter): string {
  if (filter.kind === "technician") {
    if (filter.names.length > 1) {
      return `Please ask about one technician at a time (${filter.names.join(", ")}), for example "What jobs did technician ${filter.names[0]} complete last week?".`;
    }
    return `Job values cannot be split by technician. To see ${filter.names[0]}'s completed jobs, ask "What jobs did technician ${filter.names[0]} complete this week?".`;
  }
  const what = filter.kind === "branch" ? "branch" : "service type";
  return `Job counts and values cover all your branches and service types together, so they cannot be split by ${what} ("${filter.name}"). Ask without it, or use the KPI Dashboard's branch filter.`;
}

function unsupportedResult(reason: string, mode: AiMode): AiQueryResult {
  return {
    mode: mode === "error" ? "system_fallback" : mode,
    intent: "unsupported",
    answer: reason,
    wording: "system",
    data: {},
    period: {
      label: "Not queried",
      start: "",
      endExclusive: "",
      timezone: "Asia/Kuala_Lumpur",
    },
    scope: { label: "No data queried" },
    source: "System service records",
  };
}

function clarificationResult(reason: string, mode: AiMode): AiQueryResult {
  return {
    mode: mode === "error" ? "system_fallback" : mode,
    intent: "clarification",
    answer: reason,
    wording: "system",
    data: {},
    period: {
      label: "Not queried",
      start: "",
      endExclusive: "",
      timezone: "Asia/Kuala_Lumpur",
    },
    scope: { label: "No data queried" },
    source: "System service records",
  };
}

/** Exported for UI only; formats a result's completion timestamp for display. */
export function formatResultTimestamp(iso: string): string {
  return formatMalaysiaDateTime(iso);
}
