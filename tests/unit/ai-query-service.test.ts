import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runControlledQuery } from "@/lib/ai/query-service";

const { callRpc, send } = vi.hoisted(() => ({ callRpc: vi.fn(), send: vi.fn() }));

vi.mock("@/lib/auth/session", () => ({
  requireProfile: vi.fn(async () => ({ allBranches: true, branchId: null })),
}));
vi.mock("@/lib/data/rpc", () => ({ callRpc }));
vi.mock("@/lib/ai/aws-client", () => ({ createBedrockClient: () => ({ send }) }));

function modelResponse(result: unknown) {
  return { output: { message: { content: [{ text: JSON.stringify(result) }] } } };
}

describe("operations query grounding", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("AI_PROVIDER", "bedrock");
    vi.stubEnv("AWS_REGION", "ap-southeast-1");
    vi.stubEnv("BEDROCK_MODEL_ID", "test-model");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-12T09:00:00.000Z"));
  });

  afterEach(() => {
    vi.resetAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("clarifies an unsupported period before calling Bedrock or the database", async () => {
    const result = await runControlledQuery({ question: "How many jobs were completed last month?" });

    expect(result.intent).toBe("clarification");
    expect(result.period.label).toBe("Not queried");
    expect(send).not.toHaveBeenCalled();
    expect(callRpc).not.toHaveBeenCalled();
  });

  it("keeps the question period when a model or default filter picks another one", async () => {
    send.mockResolvedValue(modelResponse({
      intent: { type: "completed_job_count", period: { kind: "last_week" } },
      answerFormat: "period_first",
    }));
    callRpc.mockResolvedValue(3);

    const result = await runControlledQuery({
      question: "How many jobs were completed today?",
      context: { period: "this_week" },
    });

    expect(result.mode).toBe("ai");
    expect(result.answer).toBe("Today, 3 jobs were completed.");
    // The classification, then one wording attempt. The mock repeats the classification JSON,
    // which is not a sentence, so the code's draft is kept.
    expect(send).toHaveBeenCalledTimes(2);
    expect(result.wording).toBe("system");
    expect(callRpc).toHaveBeenCalledWith("metric_completed_jobs", {
      p_start: "2026-12-11T16:00:00.000Z",
      p_end: "2026-12-12T16:00:00.000Z",
      p_branch_id: null,
    });
  });

  it("uses the UI default when a question omits its period", async () => {
    vi.stubEnv("AI_PROVIDER", "none");
    callRpc.mockResolvedValue(2);

    const result = await runControlledQuery({
      question: "How many jobs were completed?",
      context: { period: "last_week" },
    });

    expect(result.mode).toBe("system_fallback");
    expect(result.period.label).toBe("Last week");
    expect(result.data).toEqual({ count: 2 });
  });

  it("renders actual tied leaders when the model supplies a fabricated result as a format", async () => {
    send.mockResolvedValue(modelResponse({
      intent: { type: "top_technicians", period: { kind: "this_week" } },
      answerFormat: "Zed led with 4 completed jobs.",
    }));
    const leaders = [
      { technicianName: "Ali", jobsCompleted: 2 },
      { technicianName: "John", jobsCompleted: 2 },
    ];
    callRpc.mockResolvedValue([{ total_completed: 4, leaders, rows: leaders }]);

    const result = await runControlledQuery({
      question: "Which technician completed the most jobs this week?",
    });

    expect(result.mode).toBe("system_fallback");
    expect(result.answer).toBe("Ali and John tied for the most jobs this week (2 each).");
    expect(result.data).toMatchObject({ totalCompleted: 4, leaders });
  });
});

const job = (orderNo: string, serviceType: string) => ({
  orderNo,
  serviceType,
  technicianName: "Ali",
  completedAt: "2026-12-03T03:00:00.000Z",
  finalAmountSen: 12000,
});

function workloadRow(name: string, active: number, completed: number, overload: boolean) {
  return {
    technician_id: `${name}-id`,
    technician_name: name,
    active_jobs: active,
    scheduled_jobs: 0,
    completed_jobs: completed,
    potential_overload: overload,
    team_mean_active: 1.75,
    technician_count: 4,
    threshold_multiplier: 1.5,
    min_active_jobs: 3,
  };
}

describe("answers in the brief's format", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("AI_PROVIDER", "none");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-12T09:00:00.000Z"));
  });

  afterEach(() => {
    vi.resetAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  function mockTechnicianJobs(total: number, jobs: ReturnType<typeof job>[]) {
    callRpc.mockImplementation(async (name: string) => {
      if (name === "ai_resolve_technician") return [{ id: "ali-id", display_name: "Ali" }];
      if (name === "ai_completed_jobs") {
        return [{ total_count: total, shown_count: jobs.length, truncated: total > jobs.length, jobs }];
      }
      throw new Error(`unexpected rpc ${name}`);
    });
  }

  it("lists a technician's jobs one per line", async () => {
    mockTechnicianJobs(3, [job("ORDER1235", "Cleaning"), job("ORDER1297", "Repair"), job("ORDER1298", "Gas refill")]);

    const result = await runControlledQuery({ question: "What jobs did Technician Ali complete last week?" });

    expect(result.answer).toBe(
      "Technician Ali completed 3 jobs last week:\nORDER1235 – Cleaning\nORDER1297 – Repair\nORDER1298 – Gas refill"
    );
    expect(result.scope.label).toBe("All branches");
    expect(result.period.label).toBe("Last week");
  });

  it("handles one job, no jobs and a cut-short list", async () => {
    mockTechnicianJobs(1, [job("ORDER1235", "Cleaning")]);
    expect((await runControlledQuery({ question: "What jobs did Ali complete today?" })).answer).toBe(
      "Technician Ali completed 1 job today:\nORDER1235 – Cleaning"
    );

    mockTechnicianJobs(0, []);
    expect((await runControlledQuery({ question: "What jobs did Ali complete today?" })).answer).toBe(
      "Technician Ali completed no jobs today."
    );

    const twenty = Array.from({ length: 20 }, (_, i) => job(`ORDER${2000 + i}`, "Cleaning"));
    mockTechnicianJobs(25, twenty);
    const long = await runControlledQuery({ question: "What jobs did Ali complete this week?" });
    expect(long.answer.split("\n")).toHaveLength(22);
    expect(long.answer.endsWith("…and 5 more.")).toBe(true);
  });

  it("writes counts for one, many, none and a custom range", async () => {
    callRpc.mockResolvedValue(1);
    expect((await runControlledQuery({ question: "How many jobs were completed today?" })).answer).toBe(
      "1 job was completed today."
    );
    callRpc.mockResolvedValue(0);
    expect((await runControlledQuery({ question: "How many jobs were completed today?" })).answer).toBe(
      "No jobs were completed today."
    );
    callRpc.mockResolvedValue(4);
    expect(
      (await runControlledQuery({ question: "How many jobs were completed from 2026-12-01 to 2026-12-07?" })).answer
    ).toBe("4 jobs were completed from 1 Dec 2026 to 7 Dec 2026.");
  });

  it("names a single top technician", async () => {
    const leaders = [{ technicianName: "Bala", jobsCompleted: 5 }];
    callRpc.mockResolvedValue([{ total_completed: 11, leaders, rows: leaders }]);
    expect(
      (await runControlledQuery({ question: "Which technician completed the most jobs this week?" })).answer
    ).toBe("Technician Bala completed the most jobs this week (5).");
  });

  it("gives the brief's overload sentence first, then the open-jobs signal", async () => {
    callRpc.mockResolvedValue([
      workloadRow("Bala", 4, 5, true),
      workloadRow("Ali", 1, 3, false),
      workloadRow("John", 1, 2, false),
      workloadRow("Yusoff", 1, 1, false),
    ]);

    const result = await runControlledQuery({ question: "Which technician might be overloaded this week?" });
    const [first, second, third] = result.answer.split("\n");

    expect(first).toBe(
      "Technician Bala completed 5 jobs this week, which is significantly higher than the team average of 2.8."
    );
    expect(second).toBe(
      "Technician Bala has 4 active jobs right now (assigned or in progress), against a team average of 1.8."
    );
    expect(third).toMatch(/possible workload signal for manager review, not a performance judgment/);
    expect(result.data).toMatchObject({ highCompleterCount: 1, teamAverageCompleted: 2.75, flaggedCount: 1 });
    // Up to the RPC's maximum, so a 40-team company still gets the team-average comparison.
    expect(callRpc).toHaveBeenCalledWith("ai_workload_insight", expect.objectContaining({ p_limit: 50 }));
  });

  it("skips the average comparison when not every technician was returned", async () => {
    callRpc.mockResolvedValue([{ ...workloadRow("Bala", 4, 5, true), technician_count: 30 }]);

    const result = await runControlledQuery({ question: "Is anyone overloaded this week?" });

    expect(result.answer).not.toMatch(/team average of 2/);
    expect(result.answer.startsWith("Technician Bala has 4 active jobs right now")).toBe(true);
    expect(result.data).toMatchObject({ truncated: true, teamAverageCompleted: null });
  });

  it("ignores a model technician name that is not in the question", async () => {
    vi.stubEnv("AI_PROVIDER", "bedrock");
    vi.stubEnv("AWS_REGION", "ap-southeast-1");
    vi.stubEnv("BEDROCK_MODEL_ID", "test-model");
    send.mockResolvedValue(modelResponse({
      intent: { type: "completed_jobs_by_technician", technicianName: "Bala", period: { kind: "last_week" } },
      answerFormat: "answer_first",
    }));
    mockTechnicianJobs(1, [job("ORDER1235", "Cleaning")]);

    const result = await runControlledQuery({ question: "What jobs did Technician Ali complete last week?" });

    expect(result.mode).toBe("system_override");
    expect(callRpc).toHaveBeenCalledWith("ai_resolve_technician", { p_name: "Ali", p_branch_id: null });
    expect(result.answer.startsWith("Technician Ali completed 1 job last week:")).toBe(true);
  });

  it("asks which technician when the model's name is not in the question and the rules find none", async () => {
    vi.stubEnv("AI_PROVIDER", "bedrock");
    vi.stubEnv("AWS_REGION", "ap-southeast-1");
    vi.stubEnv("BEDROCK_MODEL_ID", "test-model");
    send.mockResolvedValue(modelResponse({
      intent: { type: "completed_jobs_by_technician", technicianName: "Bala", period: { kind: "this_week" } },
      answerFormat: "answer_first",
    }));

    const result = await runControlledQuery({ question: "How many jobs did he complete this week?" });

    expect(result.intent).toBe("clarification");
    expect(result.mode).toBe("system_override");
    expect(result.answer.startsWith("Which technician do you mean?")).toBe(true);
    // Only the technician and branch lists were read; no job data.
    expect(callRpc.mock.calls.map(([name]) => name).sort()).toEqual(["list_scoped_branches", "list_technicians"]);
  });

  function mockDirectory(jobs: ReturnType<typeof job>[] = [job("ORDER1235", "Cleaning")]) {
    callRpc.mockImplementation(async (name: string) => {
      if (name === "list_technicians") {
        return ["Ali", "John", "Bala", "Yusoff"].map((display_name) => ({ id: `${display_name}-id`, display_name }));
      }
      if (name === "list_scoped_branches") {
        return [
          { id: "sha", name: "Shah Alam" },
          { id: "kul", name: "Kuala Lumpur" },
          { id: "pen", name: "Penang" },
        ];
      }
      if (name === "ai_resolve_technician") return [{ id: "ali-id", display_name: "Ali" }];
      if (name === "ai_completed_jobs") {
        return [{ total_count: jobs.length, shown_count: jobs.length, truncated: false, jobs }];
      }
      if (name === "metric_completed_jobs") return 12;
      if (name === "metric_completed_amount_sen") return 345600;
      throw new Error(`unexpected rpc ${name}`);
    });
  }

  it("answers a count about one technician with that technician's jobs, in both modes", async () => {
    mockDirectory();
    for (const question of [
      "How many jobs for ali this week?",
      "Ali completed how many jobs this week?",
      "how many jobs were completed this week by ALI?",
    ]) {
      const result = await runControlledQuery({ question });
      expect(result.intent, question).toBe("completed_jobs_by_technician");
      expect(result.answer, question).toBe("Technician Ali completed 1 job this week:\nORDER1235 – Cleaning");
    }

    vi.stubEnv("AI_PROVIDER", "bedrock");
    vi.stubEnv("AWS_REGION", "ap-southeast-1");
    vi.stubEnv("BEDROCK_MODEL_ID", "test-model");
    send.mockResolvedValue(modelResponse({
      intent: { type: "completed_job_count", period: { kind: "this_week" } },
      answerFormat: "answer_first",
    }));
    const modelRead = await runControlledQuery({ question: "how many jobs did ali complete this week?" });
    expect(modelRead.mode).toBe("ai");
    expect(modelRead.answer).toBe("Technician Ali completed 1 job this week:\nORDER1235 – Cleaning");
  });

  it("asks instead of giving everyone's value, branch or service total", async () => {
    mockDirectory();
    const cases: Array<[string, string]> = [
      ["How much did ali make this week?", "Job values cannot be split by technician."],
      ["What is the total completed job value for Ali this week?", "Job values cannot be split by technician."],
      ["How many jobs were completed in Penang this week?", 'cannot be split by branch ("Penang")'],
      ["How many jobs were completed in KL today?", 'cannot be split by branch ("Kuala Lumpur")'],
      ["How many cleaning jobs were completed today?", 'cannot be split by service type ("cleaning")'],
      ["How many jobs did Ali and John complete this week?", "Please ask about one technician at a time"],
      ["How many jobs did everyone except Ali complete this week?", "Answers cannot leave anyone or anything out"],
    ];
    for (const [question, reason] of cases) {
      const result = await runControlledQuery({ question });
      expect(result.intent, question).toBe("clarification");
      expect(result.answer, question).toContain(reason);
    }
    const queried = callRpc.mock.calls.map(([name]) => name);
    expect(queried).not.toContain("metric_completed_jobs");
    expect(queried).not.toContain("metric_completed_amount_sen");
  });

  it("answers ordinary count and value questions in any casing or with a greeting", async () => {
    mockDirectory();
    for (const question of [
      "How Many Jobs Have Been Completed Today?",
      "HOW MANY JOBS WERE COMPLETED TODAY?",
      "Hi, May I know how many jobs were completed today?",
      "Good Morning! How many jobs were completed today, Malaysia Time?",
    ]) {
      const result = await runControlledQuery({ question });
      expect(result.intent, question).toBe("completed_job_count");
      expect(result.answer, question).toBe("12 jobs were completed today.");
    }
    const value = await runControlledQuery({ question: "What Is The Total Completed Job Value This Week?" });
    expect(value.intent).toBe("completed_job_amount");
  });

  it("does not give the completed figure for open, pending, cancelled or unfinished jobs", async () => {
    mockDirectory();
    for (const question of [
      "How many jobs are still pending today?",
      "How many jobs haven't been completed this week?",
      "How many jobs are not completed yet this week?",
      "How many jobs were cancelled this week?",
      "How many jobs are in progress today?",
      "What is the total amount of cancelled jobs this week?",
      "Which technician has the most open jobs this week?",
      "How many new jobs came in today?",
    ]) {
      const result = await runControlledQuery({ question });
      expect(result.intent, question).toBe("clarification");
      expect(result.answer, question).toContain("Answers here cover completed jobs only");
    }
    const queried = callRpc.mock.calls.map(([name]) => name);
    expect(queried).not.toContain("metric_completed_jobs");
    expect(queried).not.toContain("metric_completed_amount_sen");
    expect(queried).not.toContain("ai_completed_jobs");
  });

  it("asks instead of answering for the one technician a question leaves out", async () => {
    mockDirectory();
    for (const question of [
      "Excluding Ali's jobs, how many jobs were completed this week?",
      "How many jobs were completed this week, not counting Ali's jobs?",
      "How many jobs were completed this week without Yusoff's jobs?",
      "Other than John's jobs, how many were completed today?",
    ]) {
      const result = await runControlledQuery({ question });
      expect(result.intent, question).toBe("clarification");
      expect(result.answer, question).toContain("Answers cannot leave anyone or anything out");
    }
    expect(callRpc.mock.calls.map(([name]) => name)).not.toContain("ai_completed_jobs");
  });

  it("reads a pasted no-break space, a tab or a double space like a normal space", async () => {
    mockDirectory();
    for (const question of [
      "What jobs did technician\u00a0Ali complete last\u00a0week?",
      "how many jobs did  ali complete last week?",
      "What jobs did\tAli complete last week?",
    ]) {
      const result = await runControlledQuery({ question });
      expect(result.intent, question).toBe("completed_jobs_by_technician");
      expect(result.answer, question).toBe("Technician Ali completed 1 job last week:\nORDER1235 – Cleaning");
    }
  });

  it("still answers the workload question when it mentions open jobs", async () => {
    callRpc.mockResolvedValue([
      workloadRow("Bala", 4, 5, true),
      workloadRow("Ali", 1, 3, false),
      workloadRow("John", 1, 2, false),
      workloadRow("Yusoff", 1, 1, false),
    ]);
    const result = await runControlledQuery({ question: "Which technician has too many open jobs this week?" });
    expect(result.intent).toBe("workload_insight");
  });

  it("uses the bare name when the model writes a title or a possessive", async () => {
    vi.stubEnv("AI_PROVIDER", "bedrock");
    vi.stubEnv("AWS_REGION", "ap-southeast-1");
    vi.stubEnv("BEDROCK_MODEL_ID", "test-model");
    for (const technicianName of ["Technician Ali", "Ali's", "Ali last week"]) {
      vi.clearAllMocks();
      send.mockResolvedValue(modelResponse({
        intent: { type: "completed_jobs_by_technician", technicianName, period: { kind: "last_week" } },
        answerFormat: "answer_first",
      }));
      mockTechnicianJobs(1, [job("ORDER1235", "Cleaning")]);
      const result = await runControlledQuery({ question: "What were Ali's completed jobs last week?" });
      expect(result.mode, technicianName).toBe("ai");
      expect(callRpc).toHaveBeenCalledWith("ai_resolve_technician", { p_name: "Ali", p_branch_id: null });
      expect(result.answer.startsWith("Technician Ali completed 1 job last week:"), technicianName).toBe(true);
    }
  });

  it("puts the period first when the model asks for that order", async () => {
    vi.stubEnv("AI_PROVIDER", "bedrock");
    vi.stubEnv("AWS_REGION", "ap-southeast-1");
    vi.stubEnv("BEDROCK_MODEL_ID", "test-model");
    send.mockResolvedValue(modelResponse({
      intent: { type: "completed_jobs_by_technician", technicianName: "Ali", period: { kind: "last_week" } },
      answerFormat: "period_first",
    }));
    mockTechnicianJobs(1, [job("ORDER1235", "Cleaning")]);

    const result = await runControlledQuery({ question: "Last week, what jobs did Ali complete?" });

    expect(result.mode).toBe("ai");
    expect(result.answer).toBe("Last week, Technician Ali completed 1 job:\nORDER1235 – Cleaning");
  });
});

function textReply(text: string) {
  return { output: { message: { content: [{ text }] } } };
}

describe("checked AI wording for short answers", () => {
  const countClassification = modelResponse({
    intent: { type: "completed_job_count", period: { kind: "today" } },
    answerFormat: "answer_first",
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("AI_PROVIDER", "bedrock");
    vi.stubEnv("AWS_REGION", "ap-southeast-1");
    vi.stubEnv("BEDROCK_MODEL_ID", "test-model");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-12T09:00:00.000Z"));
  });

  afterEach(() => {
    vi.resetAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("shows the model's rewording when it states the same facts, and never sends the question", async () => {
    send.mockResolvedValueOnce(countClassification).mockResolvedValueOnce(textReply("Today, 3 jobs were completed."));
    callRpc.mockResolvedValue(3);

    const result = await runControlledQuery({ question: "How many jobs were completed today?" });

    expect(result).toMatchObject({ mode: "ai", wording: "ai_checked", answer: "Today, 3 jobs were completed." });
    expect(send).toHaveBeenCalledTimes(2);
    const wordingInput = send.mock.calls[1][0].input;
    const sent = wordingInput.messages[0].content[0].text as string;
    expect(JSON.parse(sent)).toEqual({
      draft: "3 jobs were completed today.",
      facts: { period: "today", jobsCompleted: 3 },
    });
    expect(sent).not.toContain("How many");
    expect(wordingInput.inferenceConfig.maxTokens).toBe(150);
  });

  it.each([
    ["an invented number", () => send.mockResolvedValueOnce(textReply("Today, 4 jobs were completed."))],
    ["a timeout", () => send.mockRejectedValueOnce(Object.assign(new Error("AbortError"), { name: "AbortError" }))],
    ["an empty reply", () => send.mockResolvedValueOnce({ output: { message: { content: [] } } })],
    ["a refusal", () => send.mockResolvedValueOnce(textReply("Sorry, I cannot help with that."))],
  ])("keeps the code's answer after %s", async (_name, arrangeWording) => {
    send.mockResolvedValueOnce(countClassification);
    arrangeWording();
    callRpc.mockResolvedValue(3);

    const result = await runControlledQuery({ question: "How many jobs were completed today?" });

    expect(result).toMatchObject({
      mode: "ai",
      wording: "system",
      answer: "3 jobs were completed today.",
    });
  });

  it("rejects a top-technician reply that adds a name", async () => {
    send
      .mockResolvedValueOnce(modelResponse({
        intent: { type: "top_technicians", period: { kind: "this_week" } },
        answerFormat: "answer_first",
      }))
      .mockResolvedValueOnce(textReply("Bala and Ali completed the most jobs this week (5)."));
    const leaders = [{ technicianName: "Bala", jobsCompleted: 5 }];
    callRpc.mockResolvedValue([{ total_completed: 9, leaders, rows: leaders }]);

    const result = await runControlledQuery({ question: "Which technician completed the most jobs this week?" });

    expect(result.wording).toBe("system");
    expect(result.answer).toBe("Technician Bala completed the most jobs this week (5).");
  });

  it("keeps the payments note after a reworded amount", async () => {
    send
      .mockResolvedValueOnce(modelResponse({
        intent: { type: "completed_job_amount", period: { kind: "last_week" } },
        answerFormat: "answer_first",
      }))
      .mockResolvedValueOnce(textReply("Jobs completed last week come to RM1,240.50."));
    callRpc.mockResolvedValue(124050);

    const result = await runControlledQuery({ question: "What is the total completed job value last week?" });

    expect(result.wording).toBe("ai_checked");
    expect(result.answer).toBe(
      "Jobs completed last week come to RM\u00a01,240.50. Collected payments are tracked separately."
    );
  });

  it("never rewords a job list or a zero result", async () => {
    send
      .mockResolvedValueOnce(modelResponse({
        intent: { type: "completed_job_count", period: { kind: "today" } },
        answerFormat: "answer_first",
      }));
    callRpc.mockResolvedValue(0);

    const zero = await runControlledQuery({ question: "How many jobs were completed today?" });

    expect(zero).toMatchObject({ wording: "system", answer: "No jobs were completed today." });
    expect(send).toHaveBeenCalledTimes(1);

    send.mockReset();
    send.mockResolvedValueOnce(modelResponse({
      intent: { type: "completed_jobs_by_technician", technicianName: "Ali", period: { kind: "last_week" } },
      answerFormat: "answer_first",
    }));
    callRpc.mockImplementation(async (name: string) => {
      if (name === "ai_resolve_technician") return [{ id: "ali-id", display_name: "Ali" }];
      return [{ total_count: 1, shown_count: 1, truncated: false, jobs: [job("ORDER1235", "Cleaning")] }];
    });

    const list = await runControlledQuery({ question: "What jobs did Technician Ali complete last week?" });

    expect(list).toMatchObject({ wording: "system", answer: "Technician Ali completed 1 job last week:\nORDER1235 – Cleaning" });
    expect(send).toHaveBeenCalledTimes(1);
  });
});
