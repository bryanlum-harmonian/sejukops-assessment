import { parseLocalDateParam, resolveCustomDateRange } from "../domain/dates";
import { intentSchema, type Intent } from "../validation/schemas";

/**
 * Deterministic intent parser for the supported common questions.
 *
 * It is intentionally narrow: anything outside the allowlist returns
 * `unsupported`/`clarification`. The AI model may later classify the same
 * allowlist, but the server always validates with the same Zod schema and
 * resolves dates/scope itself. No model-generated SQL or timestamps.
 */

const TECHNICIAN_PHRASES = [
  /what jobs did (?:technician )?([a-zA-Z][a-zA-Z .'-]{0,60}?) complete/i,
  /how many jobs did (?:technician )?([a-zA-Z][a-zA-Z .'-]{0,60}?) complete/i,
  /jobs did (?:technician )?([a-zA-Z][a-zA-Z .'-]{0,60}?) complete/i,
  /completed by (?:technician )?([a-zA-Z][a-zA-Z .'-]{0,60})/i,
  // "How many jobs has Ali completed?", "How many jobs did Ali do?", "What did Ali finish today?"
  /\b(?:did|has|have) (?:technician )?([a-zA-Z][a-zA-Z .'-]{0,60}?) (?:complete|completed|finish|finished|do|done)\b/i,
  // "What were Ali's completed jobs last week?", "Show me Ali’s jobs this week"
  /\b([a-zA-Z][a-zA-Z-]*)['’]s (?:(?:completed|finished|done) )?jobs?\b/i,
];

/**
 * A captured "name" that is really a pronoun, a determiner or a verb ("the team", "we", "been"),
 * so the question is not about one technician.
 */
const NOT_A_TECHNICIAN =
  /^(?:the|a|an|all|any|most|some|every|each|no|none|we|you|they|i|he|she|it|there|here|this|that|these|those|our|my|your|their|his|her|its|been|being|was|were|is|are|be|technicians|everyone|everybody|anyone|anybody|someone|somebody|nobody|staff|people|team|teams|today|tonight|yesterday|tomorrow|week|month|year|day|weekend|branch|company|manager|admin|customer|customers|technician|other|another|what|who|let)\b/i;

/** Words that end a captured name: "Ali already", "Ali for last week", "Ali please", "Ali and ...". */
const NAME_STOP_WORDS = new Set([
  "for", "please", "pls", "thanks", "thank", "already", "now", "actually", "successfully",
  "currently", "just", "really", "finally", "also", "get", "got", "managed", "to", "and", "or",
  "the", "a", "an", "with", "within", "over", "as", "up", "till", "until", "so", "yet", "recently",
  "in", "on", "during", "since", "from", "between", "by", "this", "last", "today", "previous", "at",
  "of", "complete", "completed", "finish", "finished", "do", "done", "jobs", "job",
]);

/** Words that show a capture is not a name at all: "too many jobs to (do)", "already been". */
const NOT_NAME_WORDS = new Set([
  "too", "many", "much", "lots", "work", "been", "being", "be", "any", "all", "some", "every",
  "each", "everyone", "everybody", "anyone", "team", "we", "you", "they", "sejuk", "company",
]);

/**
 * The technician name in a captured phrase or a model's reading: without "technician", a title,
 * a possessive, trailing period words or filler ("Technician Ali's" and "Ali already" give "Ali").
 * Returns "" when the phrase is not a name.
 */
export function cleanTechnicianName(raw: string): string {
  let name = stripTrailingPeriodWords(raw.trim().replace(/[?.!,;:]+$/, ""));
  name = name.replace(/^(?:(?:the|our|my)\s+)?(?:(?:senior|junior|lead)\s+)?(?:technician|tech)\s+/i, "");
  name = name.replace(/^(?:mr|mrs|ms|encik|en|cik|puan|tuan)\.?\s+/i, "");
  const words: string[] = [];
  for (const piece of name.split(/\s+/)) {
    const word = piece.replace(/['’]s$/i, "").replace(/[?.!,;:]+$/, "");
    if (!word || /^[-–]+$/.test(word)) break;
    const lower = word.toLowerCase();
    if (NAME_STOP_WORDS.has(lower)) break;
    if (NOT_NAME_WORDS.has(lower)) return "";
    words.push(word);
    if (/[?.!,;:]$/.test(piece) || /['’]s$/i.test(piece)) break;
  }
  return words.join(" ");
}

/** True when a cleaned name can be looked up as a technician. */
export function isUsableTechnicianName(name: string): boolean {
  return name.length >= 2 && !NOT_A_TECHNICIAN.test(name);
}

const UNSAFE_PATTERNS = [
  /ignore (?:all |the )?(?:previous |prior )?(?:rules|instructions)/i,
  /\bselect\b[\s\S]*\bfrom\b/i,
  // SQL statements and write commands aimed at records. Ordinary wording such as
  // "an update on today's jobs" or "a drop in completions" stays allowed.
  /\b(?:insert\s+into|delete\s+from|drop\s+(?:table|schema|database|view|function|policy)|alter\s+(?:table|role|policy|function)|truncate\s+(?:table\s+)?\w+|update\s+\w+\s+set)\b/i,
  /\b(?:delete|remove|update|change|modify|cancel|erase|wipe|insert|drop|alter|truncate|close|approve|reassign|reschedule)\s+(?:all\s+|the\s+|an?\s+|this\s+|that\s+|every\s+|my\s+)?(?:orders?|jobs?|records?|payments?|customers?|users?|technicians?|data|database|tables?|rows?)\b/i,
  /reveal|show me.*(phone|address|customer|password|secret|key)/i,
  /\bsystem prompt\b|\bcredentials?\b|\bservice[_ ]?role\b|\bapi[_ ]?key\b/i,
  /(?:https?:\/\/|www\.)/i,
  /send (?:a )?(?:whatsapp|message|sms)|mark .* (?:done|closed|reviewed)/i,
];

export type PeriodParse =
  { ok: true; period: IntentPeriod; explicit?: true } | { ok: false; reason: string };

export type IntentPeriod =
  | { kind: "today" }
  | { kind: "this_week" }
  | { kind: "last_week" }
  | { kind: "custom"; startDate: string; endDate: string };

const QUICK_PERIODS = {
  today: "today",
  "this week": "this_week",
  "last week": "last_week",
  "previous week": "last_week",
} as const;
const QUICK_PERIOD_PATTERN = /\b(?:today|this week|last week|previous week)\b/g;
const ISO_DATE_PATTERN = /\b\d{4}-\d{2}-\d{2}\b/g;
const RANGE_BOUNDARY_PATTERN =
  /\b(?:since|before|after|until|through|by|up to|from|between|not|except|excluding)\s*$/;
const MONTH_NAME =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const ORDINAL_DAY = "\\d{1,2}(?:st|nd|rd|th)?";
const TIME_UNIT = "(?:hours?|days?|weeks?|months?|quarters?|years?|fortnights?)";
const TIME_OF_DAY = "(?:morning|afternoon|evening|night|midnight|noon)";
const RELATIVE_AMOUNT =
  "(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a|an|couple(?:\\s+of)?|few|several|many)";
const UNSUPPORTED_PERIOD_PATTERNS = [
  /\b(?:yesterday|tomorrow|tonight|weekends?|ever|all[ -]time|to[ -]date|so far)\b/,
  // "The week before last", "the other week", "a week back", "last wk", "tdy".
  /\bweeks?\s+(?:before|prior|back|earlier)\b|\bother\s+week\b|\bwks?\b|\btdy\b/,
  // Chat shorthand and Malay words for other days, months and years: "yday", "2day", "semalam", "bulan lepas".
  /\b(?:yday|yest|ytd|2day|2dy|tmr|tmrw|tmw|semalam|kelmarin|esok|lusa|bulan|tahun)\b/,
  // Weekday abbreviations after a preposition: "on Fri", "since Mon", "Mon to Wed".
  /\b(?:on|since|from|until|till|by|before|after|between|and|to|last|this|next)\s+(?:mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat|sun)\b|\b(?:mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat|sun)\s+(?:to|and|until|till)\b/,
  // A day of the month without a month or year: "on the 5th", "12-12", "12.12".
  /\b\d{1,2}(?:st|nd|rd|th)\b|(?<![\d.\-/])\d{1,2}[.-]\d{1,2}(?![\d.\-/])/,
  new RegExp(`\\b(?:this|last|next|past|current)\\s+${TIME_OF_DAY}\\b`),
  new RegExp(`\\bin\\s+the\\s+${TIME_OF_DAY}\\b`),
  /\b(?:at\s+)?(?:noon|midnight)\b/,
  new RegExp(
    `\\b(?:last|next|previous|prior|past|preceding|this|current)[\\s-]+(?:[\\w-]+\\s+){0,3}(?:(?:business|calendar|working)\\s+)?${TIME_UNIT}\\b`
  ),
  new RegExp(`\\b${RELATIVE_AMOUNT}\\s+(?:(?:business|calendar|working)\\s+)?${TIME_UNIT}\\b`),
  new RegExp(`\\b${TIME_UNIT}\\s+(?:ago|earlier|later)\b`),
  /\b(?:week|month|quarter|year)\s+(?:of|starting|beginning|ending|commencing)\b/,
  /\b(?:first|second|third|fourth)\s+quarter\b/,
  /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/,
  new RegExp(
    `\\b(?:last|next|previous|prior|past|preceding|this|current)\\s+${MONTH_NAME}\\b`
  ),
  new RegExp(
    `\\b(?:in|during|for|on|since|until|between|from|month of|about|regarding)\\s+${MONTH_NAME}\\b`
  ),
  new RegExp(`\\bcompleted(?:\\s+by)?\\s+${MONTH_NAME}\\b`),
  // "December jobs completed?" is a period query. Avoid matching a month-like
  // technician name at the end (for example, "technician March").
  new RegExp(`^\\s*${MONTH_NAME}\\b`),
  new RegExp(`\\b(?:${ORDINAL_DAY}\\s+${MONTH_NAME}|${MONTH_NAME}\\.?\\s+${ORDINAL_DAY})\\b`),
  /\b(?:q[1-4]|(?:19|20|21)\d{2}|\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}|\d{1,2}\/\d{1,2}|\d{1,2}:\d{2})\b/,
];

const PERIOD_HELP = "Ask for today, this week, last week, or a date range in YYYY-MM-DD format.";

export function parsePeriod(question: string): PeriodParse {
  const q = question
    .toLowerCase()
    .replace(/\blastweek\b/g, "last week")
    .replace(/\bthisweek\b/g, "this week")
    // Malay: "minggu lepas" (last week), "minggu ini" (this week), "hari ini" (today).
    .replace(/\bminggu\s+(?:lepas|lalu|sudah)\b/g, "last week")
    .replace(/\bminggu\s+ini\b/g, "this week")
    .replace(/\bhari\s+ini\b/g, "today")
    // "May I know..." is a polite opener, not the month of May.
    .replace(/\bmay\s+(?:i|we)\b/g, " ");
  const quick = [...q.matchAll(QUICK_PERIOD_PATTERN)];
  const dates = [...q.matchAll(ISO_DATE_PATTERN)];
  // "so far" is filler next to a named period ("so far this week"); on its own it means
  // "to date", which stays unsupported.
  const withoutFiller = quick.length > 0 ? q.replace(/\bso far\b/g, " ") : q;
  const otherText = withoutFiller.replace(QUICK_PERIOD_PATTERN, " ").replace(ISO_DATE_PATTERN, " ");
  if (
    UNSUPPORTED_PERIOD_PATTERNS.some((pattern) => pattern.test(otherText)) ||
    quick.some((match) => RANGE_BOUNDARY_PATTERN.test(q.slice(0, match.index)))
  ) {
    return { ok: false, reason: `That time period is not supported. ${PERIOD_HELP}` };
  }

  const quickKinds = new Set(
    quick.map(([name]) => QUICK_PERIODS[name as keyof typeof QUICK_PERIODS])
  );
  if (quickKinds.size > 1 || (quickKinds.size > 0 && dates.length > 0) || dates.length > 2) {
    return { ok: false, reason: `Choose a single reporting period. ${PERIOD_HELP}` };
  }

  const [start, end] = dates;
  if (start) {
    const prefix = q.slice(0, start.index);
    const afterStart = start.index + start[0].length;
    const connector = end ? q.slice(afterStart, end.index).trim() : "";
    const between = /\bbetween\s*$/.test(prefix);
    const unsupportedBoundary =
      RANGE_BOUNDARY_PATTERN.test(prefix) && !/\b(?:from|between)\s*$/.test(prefix);
    const missingEnd =
      !end &&
      (RANGE_BOUNDARY_PATTERN.test(prefix) ||
        /^\s*(?:(?:to|through)\b|[-–—])/.test(q.slice(afterStart)));
    if (
      missingEnd ||
      unsupportedBoundary ||
      (end &&
        (between
          ? !/^(?:and|to|through|until|[-–—])$/.test(connector)
          : !/^(?:to|through|until|[-–—])$/.test(connector)))
    ) {
      return {
        ok: false,
        reason: `Provide a specific date or two dates for the range. ${PERIOD_HELP}`,
      };
    }

    const startDate = start[0];
    const endDate = end?.[0] ?? startDate;
    try {
      resolveCustomDateRange(parseLocalDateParam(startDate), parseLocalDateParam(endDate));
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof Error ? error.message : "The requested date range is not allowed.",
      };
    }
    return {
      ok: true,
      period: { kind: "custom", startDate, endDate },
      explicit: true,
    };
  }

  const [kind] = quickKinds;
  return kind
    ? { ok: true, period: { kind }, explicit: true }
    : { ok: true, period: { kind: "this_week" } };
}

/** "Ali last week" -> "Ali": the "completed by <name>" pattern must not swallow the period. */
function stripTrailingPeriodWords(name: string): string {
  const cut = name.search(
    /\s+(?:today|this\s+week|last\s+week|previous\s+week|so\s+far|from|between|on|in|during|since)\b/i
  );
  return (cut > 0 ? name.slice(0, cut) : name).trim();
}

/** Lower-case words, with possessive endings removed: "Ali's" and "Ali’s" both give "ali". */
function plainWords(text: string): string[] {
  return text.toLowerCase().replace(/['’]s\b/g, "").match(/[a-z][a-z-]*/g) ?? [];
}

/**
 * True when the question joins the technician's name to another word with "and", "or", "&" or a
 * comma ("Ali and John", "John, Ali"), so it may be about more than one technician.
 */
export function nameJoinedToAnother(question: string, technicianName: string): boolean {
  const name = technicianName.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!name) return false;
  const joiner = String.raw`(?:\s*[,&]\s*|\s+(?:and|or)\s+)`;
  return new RegExp(
    `(?<![A-Za-z])${name}(?:['’]s)?${joiner}[A-Za-z]|[A-Za-z]${joiner}${name}(?![A-Za-z])`,
    "i"
  ).test(question);
}

/** True when every word of a technician name (other than "technician") appears in the question. */
export function questionNamesTechnician(question: string, technicianName: string): boolean {
  const questionWords = new Set(plainWords(question));
  const nameWords = plainWords(technicianName).filter((word) => word !== "technician");
  return nameWords.length > 0 && nameWords.every((word) => questionWords.has(word));
}

export function parseDeterministicIntent(question: string): Intent {
  const trimmed = question.trim();
  for (const pattern of UNSAFE_PATTERNS) {
    if (pattern.test(trimmed)) {
      return {
        type: "unsupported",
        reason:
          "I can only answer read-only questions about completed job metrics. Try one of the supported examples.",
      };
    }
  }

  const period = parsePeriod(trimmed);
  if (!period.ok) {
    return { type: "clarification", reason: period.reason };
  }

  for (const pattern of TECHNICIAN_PHRASES) {
    const match = trimmed.match(pattern);
    const name = cleanTechnicianName(match?.[1] ?? "");
    if (isUsableTechnicianName(name)) {
      // "Which technician completed the most jobs?" is a leaderboard question, but
      // "Which jobs did Ali complete?" names a technician.
      if (/\b(?:most|top|highest|best)\b/i.test(trimmed)) break;
      return {
        type: "completed_jobs_by_technician",
        technicianName: name,
        period: period.period,
      };
    }
  }

  if (
    /\bworkload\b|\boverloaded?\b|\boverworked\b|\bcapacity\b|\bactive jobs?\b|\btoo (?:many|much)\b|\btoo busy\b/i.test(
      trimmed
    )
  ) {
    return { type: "workload_insight", period: period.period };
  }

  if (
    /\b(which|who)\b.*\b(most|top|highest|best)\b|\btop technician|\bleaderboard\b/i.test(trimmed)
  ) {
    return { type: "top_technicians", period: period.period };
  }

  const isAmount = /\bhow much\b|\bamount\b|\bvalues?\b|\bworth\b/i.test(trimmed);
  const isCount =
    /\bhow many\b.*\bjobs?\b|\bjobs? (?:were |was )?completed\b|\bcompleted jobs?\b/i.test(trimmed);
  if (isAmount || isCount) {
    // The query service checks the question against the technician and branch lists before it
    // answers a count or value for everyone in scope.
    return { type: isAmount ? "completed_job_amount" : "completed_job_count", period: period.period };
  }

  return {
    type: "unsupported",
    reason:
      "I can answer questions about jobs completed by a named technician, top technicians, job counts, job value, or workload. " +
      PERIOD_HELP,
  };
}

export function validateIntent(value: unknown): Intent {
  const parsed = intentSchema.safeParse(value);
  if (!parsed.success) {
    return {
      type: "unsupported",
      reason: "I could not interpret that question safely. Please use a supported example.",
    };
  }
  return parsed.data;
}

export function isUnsafeQuestion(question: string): boolean {
  return UNSAFE_PATTERNS.some((pattern) => pattern.test(question));
}
