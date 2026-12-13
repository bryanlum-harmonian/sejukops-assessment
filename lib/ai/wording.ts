/**
 * Checked AI wording for the three short answers: job count, completed job value and top
 * technician.
 *
 * Code always writes a correct draft from the query rows first. The model only rewords that
 * draft, and it never sees the manager's question. A reply is used only if it passes every check
 * below; otherwise the draft is shown, so a wrong reply never reaches the manager.
 *
 * The checks allow, rather than block: the reply must state the answer's own period once, in the
 * same words; the amount and every leader's name exactly once; each number only as the job count
 * ("7 jobs", "(5)", "with 2 each"); and every other word must come from a short list of plain
 * words for that kind of answer. Anything else (a hedge, a judgment, a cause, a scope, another
 * status, a margin or a money claim) contains a word outside the list, so the reply is rejected.
 *
 * Job lists and workload signals are never reworded: a checker cannot prove that a model kept
 * every name next to the right number in a long answer.
 */

export type WordingKind = "completed_job_count" | "completed_job_amount" | "top_technicians";

export interface WordingRequest {
  kind: WordingKind;
  /** The answer written by code from the rows. Always correct; shown when a reply fails a check. */
  draft: string;
  /** The values the draft states, sent to the model next to the draft. */
  facts: Record<string, string | number | string[]>;
  /** "today", "this week", "last week", "on 1 Dec 2026" or "from 1 Dec 2026 to 7 Dec 2026". */
  period: string;
  /** Numbers the reply must state, for example the job count. */
  requiredNumbers: number[];
  /** Text the reply must contain exactly, for example the amount or each leader's name. */
  requiredText: string[];
  /** Top technicians only: more than one technician shares the top count. */
  tie?: boolean;
}

const MAX_REPLY_LENGTH = 280;

/** Plain letters and digits, spaces (including the no-break space after "RM") and simple punctuation. */
const ALLOWED_CHARACTERS = /^[A-Za-z0-9 \u00a0,.:;()'’–-]+$/;

const NUMBER_WORDS =
  /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|millions?|dozens?|half|twice|double|triple|couple|several|few|many)\b/i;

/**
 * A second, independent layer: words that change the meaning of a fact or add a claim the records
 * do not make. The word lists below already exclude all of them.
 */
const BLOCKED_WORDS =
  /\b(?:not|no|never|none|nothing|nobody|without|more|less|fewer|over|under|above|below|about|around|approximately|roughly|almost|nearly|least|only|just|still|yet|already|so far|again|pending|waiting|open|active|assigned|scheduled|overdue|late|behind|cancel\w*|delay\w*|fail\w*|expect\w*|will|would|should|could|might|may|must|need\w*|probably|likely|because|due|reasons?|recommend\w*|suggest\w*|keep|please|thank\w*|congrat\w*|kudos|great|excellent|outstanding|amazing|fantastic|impressive|good|nice|well|very|really|solid|strong|weak|poor|bad|busy|busiest|quiet|slow|record|high|higher|low|lower|increase\w*|decrease\w*|rise|rose|drop\w*|grow\w*|progress|target|goal|track|usual|normal|typical|compared|versus|vs|than|productiv\w*|performance|overload\w*|workload|average|percent|per|every|branch\w*|customers?|\w*paid|payments?|collect\w*|revenue|profits?|income|earn\w*|sales|sold|received|cash|brought|took|generat\w*|made|takings|turnover|owe[ds]?|owing|billed|invoiced|charged|spen[dt]\w*|cannot|before|after|since|until|excluding|except|reviewed|closed|approved|orders?)\b|n['’]t\b|%/i;

const LEADER_WORDS = /\b(?:most|top|highest|best|lead|leads|leading|led|ahead|first)\b/i;
const TIE_WORDS = /\b(?:tie|tied|ties|both|share|shared|jointly|joint|equal|equally|each|same)\b/i;

/** Any period wording. Outside the answer's own period phrase, none is allowed. */
const PERIOD_WORDS =
  /\b(?:today|tonight|yesterday|tomorrow|(?:this|last|next|previous|past|coming)\s+(?:week|month|year)|weekends?|weeks?|months?|years?|mornings?|afternoons?|evenings?|nights?|hours?|days?|daily|weekly|monthly)\b/i;

/** Capitalised words a reply may use besides the draft's own (names, "Dec", "RM"). */
const ORDINARY_CAPITALS = new Set([
  "A", "All", "An", "And", "Across", "As", "At", "Between", "By", "Completed", "During", "For",
  "From", "Here", "In", "It", "Job", "Jobs", "Last", "Of", "On", "Overall", "So", "Technician",
  "Technicians", "The", "There", "This", "To", "Today", "Total", "With", "Your", "RM",
]);

/**
 * The only words a reply may use, besides the period phrase, the amount and the leaders' names.
 * Every word the code's own drafts use is here, so an unchanged draft passes the word check.
 */
const WORDS: Record<WordingKind, Set<string>> = {
  completed_job_count: new Set([
    "a", "total", "of", "in", "during", "overall", "altogether", "there", "job", "jobs",
    "completed", "were", "was", "have", "has", "been", "the", "team", "technicians", "by",
  ]),
  completed_job_amount: new Set([
    "a", "total", "totals", "totalled", "totaled", "of", "in", "during", "overall", "altogether",
    "combined", "all", "the", "jobs", "completed", "final", "amount", "amounts", "amounted", "value",
    "valued", "worth", "sum", "came", "come", "comes", "to", "is", "are", "was", "were",
  ]),
  top_technicians: new Set([
    "technician", "completed", "the", "most", "jobs", "job", "number", "highest", "top", "led",
    "lead", "leads", "team", "with", "a", "of", "for", "in", "during", "and", "tied", "tie", "both",
    "shared", "share", "jointly", "joint", "equal", "equally", "each", "was", "were", "had", "has",
  ]),
};

const NAMED_PERIODS = new Set(["today", "this week", "last week"]);

const PERIOD_DATE = /\d{1,2} [A-Z][a-z]{2} \d{4}/g;

/** A whole number as the code writes counts: no leading zero, no decimals, thousands with commas. */
const COUNT_NUMBER = /^(?:0|[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*)$/;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function capitalsIn(text: string): string[] {
  return (text.match(/\b[A-Z][A-Za-z'’-]*/g) ?? []).map((word) => word.replace(/['’]s$/, ""));
}

/** Puts the reply in the app's own amount format ("RM" + no-break space), as formatMyr does. */
function normaliseAmounts(text: string): string {
  return text.replace(/RM\s*(?=\d)/g, "RM\u00a0");
}

/** Matches `text` as a whole phrase: not inside a longer word or number ("1 Dec" never in "11 Dec"). */
function wholePhrase(text: string, flags: string): RegExp {
  return new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(text)}(?![A-Za-z0-9])`, flags);
}

/**
 * Removes `phrase` from `text` when it appears exactly once; returns null otherwise.
 */
function removeOnce(text: string, phrase: RegExp): string | null {
  const count = (text.match(new RegExp(phrase.source, `${phrase.flags.replace("g", "")}g`)) ?? []).length;
  if (count !== 1) return null;
  return text.replace(phrase, " ");
}

/** True when the number at `index` in `text` is stated as the job count, in a place that says so. */
function isCountPosition(text: string, index: number, length: number, kind: WordingKind): boolean {
  const before = text.slice(0, index);
  const after = text.slice(index + length);
  if (/[-–]\s*$/.test(before)) return false;
  if (/^\s+(?:completed\s+)?jobs?\b/i.test(after)) return true;
  if (kind !== "top_technicians") return false;
  if (/\(\s*$/.test(before) && /^\s*(?:each\s*)?\)/i.test(after)) return true;
  if (/\bwith\s+$/i.test(before) && /^\s*(?:each\b|[.,;]|$)/i.test(after)) return true;
  return /^\s+each\b/i.test(after);
}

/**
 * Returns the cleaned reply when it passes every check, otherwise null (use the draft).
 */
export function acceptWording(reply: string | null | undefined, request: WordingRequest): string | null {
  if (!reply) return null;
  const text = normaliseAmounts(reply.trim().replace(/^["'“”]+|["'“”]+$/g, "").trim());

  // Shape: one or two plain sentences ending with a full stop, in plain characters.
  if (text.length === 0 || text.length > MAX_REPLY_LENGTH) return null;
  if (!ALLOWED_CHARACTERS.test(text)) return null;
  if (/https?:|www\.|:\/\//i.test(text) || /\bORDER\d/i.test(text)) return null;
  if (!text.endsWith(".")) return null;
  if (text.split(/[.!?](?:\s|$)/).filter((part) => part.trim()).length > 2) return null;

  // Words that add or change meaning, and the leader and tie claims.
  if (NUMBER_WORDS.test(text) || BLOCKED_WORDS.test(text)) return null;
  if (!/\bcompleted\b/i.test(text)) return null;
  if (request.kind === "top_technicians") {
    if (!LEADER_WORDS.test(text)) return null;
    if (request.tie ? !TIE_WORDS.test(text) : TIE_WORDS.test(text)) return null;
  } else if (LEADER_WORDS.test(text) || TIE_WORDS.test(text)) {
    return null;
  }

  // Capitalised words: only the draft's own, plus ordinary sentence starters.
  const allowedCapitals = new Set([...ORDINARY_CAPITALS, ...capitalsIn(request.draft)]);
  if (capitalsIn(text).some((word) => !allowedCapitals.has(word))) return null;

  // 1) The period: the answer's own phrase, exactly once ("the last week" reads as the past seven
  // days, so it is refused), and no other period word or date anywhere else.
  let rest: string | null = text;
  if (NAMED_PERIODS.has(request.period)) {
    if (new RegExp(`\\bthe\\s+${escapeRegExp(request.period)}\\b`, "i").test(text)) return null;
    rest = removeOnce(rest, new RegExp(`\\b${escapeRegExp(request.period)}\\b`, "i"));
  } else {
    const dates = request.period.match(PERIOD_DATE) ?? [];
    if (dates.length === 0 || dates.length > 2) return null;
    const forms =
      dates.length === 1
        ? [`on ${dates[0]}`]
        : [`from ${dates[0]} to ${dates[1]}`, `between ${dates[0]} and ${dates[1]}`];
    const matches = forms.map((form) => (text.match(wholePhrase(form, "gi")) ?? []).length);
    if (matches.reduce((sum, count) => sum + count, 0) !== 1) return null;
    const form = forms[matches.findIndex((count) => count === 1)];
    rest = text.replace(wholePhrase(form, "i"), " ");
  }
  if (rest === null || PERIOD_WORDS.test(rest)) return null;

  // 2) The amount and the leaders' names, exactly as the draft writes them, each exactly once.
  for (const value of request.requiredText) {
    const pattern =
      request.kind === "top_technicians"
        ? new RegExp(`(?<![A-Za-z])${escapeRegExp(value)}(?![A-Za-z'’])`)
        : wholePhrase(value, "");
    rest = removeOnce(rest, pattern);
    if (rest === null) return null;
  }

  // 3) Numbers: only the required counts, each written as a plain count, in a place that says it
  // is the job count. An amount answer has no number left besides its amount.
  const numbers = [...rest.matchAll(/\d[\d,.]*/g)];
  for (const match of numbers) {
    const token = match[0].replace(/[.,]+$/, "");
    if (request.kind === "completed_job_amount" || !COUNT_NUMBER.test(token)) return null;
    if (!request.requiredNumbers.includes(Number(token.replace(/,/g, "")))) return null;
    if (!isCountPosition(rest, match.index ?? 0, token.length, request.kind)) return null;
  }
  const stated = numbers.map((match) => Number(match[0].replace(/[.,]+$/, "").replace(/,/g, "")));
  if (request.requiredNumbers.some((value) => !stated.includes(value))) return null;

  // 4) Every other word comes from the short list for this kind of answer.
  const words = rest.match(/[A-Za-z]+(?:['’][A-Za-z]+)?/g) ?? [];
  if (words.some((word) => !WORDS[request.kind].has(word.toLowerCase()))) return null;

  return text;
}
