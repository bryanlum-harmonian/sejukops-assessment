import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseDeterministicIntent } from "@/lib/ai/intent";
import { classifyWithModel } from "@/lib/ai/provider";
import { runControlledQuery } from "@/lib/ai/query-service";

/**
 * T16: Bedrock can fail in many ways. None of them may break the operations window: the answer is
 * rebuilt by the deterministic parser from the same records and the result is labelled
 * `system_fallback`, so a manager is never told an AI produced something it did not.
 */

const { callRpc, send } = vi.hoisted(() => ({ callRpc: vi.fn(), send: vi.fn() }));

vi.mock("@/lib/auth/session", () => ({
  requireProfile: vi.fn(async () => ({ allBranches: true, branchId: null })),
}));
vi.mock("@/lib/data/rpc", () => ({ callRpc }));
vi.mock("@/lib/ai/aws-client", () => ({ createBedrockClient: () => ({ send }) }));

function namedError(name: string): Error {
  const error = new Error(name);
  error.name = name;
  return error;
}

function textResponse(text: string) {
  return { output: { message: { content: [{ text }] } } };
}

const UNAVAILABLE = "AI provider is unavailable or not authorized.";
const TIMED_OUT = "AI request timed out.";
const EMPTY = "AI returned an empty response.";
const BAD_SCHEMA = "AI response did not match the supported query schema.";

const validClassification = {
  intent: { type: "completed_job_count", period: { kind: "today" } },
  answerFormat: "answer_first",
};

interface FailureCase {
  name: string;
  arrange: () => void;
  reason: string;
}

const failureCases: FailureCase[] = [
  {
    name: "access denied (403)",
    arrange: () => send.mockRejectedValue(namedError("AccessDeniedException")),
    reason: UNAVAILABLE,
  },
  {
    name: "throttled (429)",
    arrange: () => send.mockRejectedValue(namedError("ThrottlingException")),
    reason: UNAVAILABLE,
  },
  {
    name: "unsupported or unknown model id",
    arrange: () => send.mockRejectedValue(namedError("ValidationException")),
    reason: UNAVAILABLE,
  },
  {
    name: "network failure",
    arrange: () => send.mockRejectedValue(new TypeError("fetch failed")),
    reason: UNAVAILABLE,
  },
  {
    name: "request aborted by the timeout",
    arrange: () => send.mockRejectedValue(namedError("AbortError")),
    reason: TIMED_OUT,
  },
  {
    name: "empty reply",
    arrange: () => send.mockResolvedValue({ output: { message: { content: [] } } }),
    reason: EMPTY,
  },
  {
    name: "reply without any JSON",
    arrange: () => send.mockResolvedValue(textResponse("Sorry, I cannot help with that.")),
    reason: BAD_SCHEMA,
  },
  {
    name: "truncated or invalid JSON",
    // Has braces, so it reaches JSON.parse (unlike a reply with no brace at all) and fails there.
    arrange: () =>
      send.mockResolvedValue(
        textResponse('{"intent":{"type":"completed_job_count","period":{"kind":"today"}')
      ),
    reason: BAD_SCHEMA,
  },
  {
    name: "an intent outside the allowlist (attempted SQL)",
    arrange: () =>
      send.mockResolvedValue(
        textResponse(
          JSON.stringify({
            intent: { type: "run_sql", sql: "select * from orders" },
            answerFormat: "answer_first",
          })
        )
      ),
    reason: BAD_SCHEMA,
  },
  {
    name: "an answer format that is free text instead of a template name",
    arrange: () =>
      send.mockResolvedValue(
        textResponse(
          JSON.stringify({ ...validClassification, answerFormat: "Ali completed 99 jobs." })
        )
      ),
    reason: BAD_SCHEMA,
  },
];

describe("Bedrock failure modes (T16)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("AI_PROVIDER", "bedrock");
    vi.stubEnv("AWS_REGION", "ap-southeast-1");
    vi.stubEnv("BEDROCK_MODEL_ID", "test-model");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date("2026-12-12T09:00:00.000Z"));
  });

  afterEach(() => {
    vi.resetAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it.each(failureCases)("$name is reported as a labelled fallback, never thrown", async (failure) => {
    failure.arrange();

    const result = await classifyWithModel("How many jobs were completed today?");

    expect(result).toEqual({ ok: false, mode: "system_fallback", reason: failure.reason });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each(failureCases)(
    "$name still answers the manager from the same records, labelled as a system fallback",
    async (failure) => {
      failure.arrange();
      callRpc.mockResolvedValue(3);

      const result = await runControlledQuery({ question: "How many jobs were completed today?" });

      // The model really was asked (once) and failed; the answer then came from the parser.
      expect(send).toHaveBeenCalledTimes(1);
      expect(result.mode).toBe("system_fallback");
      expect(result.intent).toBe("completed_job_count");
      expect(result.answer).toBe("3 jobs were completed today.");
      expect(result.period.label).toBe("Today");
      expect(result.source).toBe("System service records");
      expect(callRpc).toHaveBeenCalledWith("metric_completed_jobs", {
        p_start: "2026-12-11T16:00:00.000Z",
        p_end: "2026-12-12T16:00:00.000Z",
        p_branch_id: null,
      });
    }
  );

  it("does not call the provider at all when AI is switched off", async () => {
    vi.stubEnv("AI_PROVIDER", "none");

    const result = await classifyWithModel("How many jobs were completed today?");

    expect(result).toEqual({
      ok: false,
      mode: "system_fallback",
      reason: "AI model is not configured.",
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("does not call the provider when the model id is missing", async () => {
    vi.stubEnv("BEDROCK_MODEL_ID", "");

    const result = await classifyWithModel("How many jobs were completed today?");

    expect(result.ok).toBe(false);
    expect(result.reason).toBe("AI model is not configured.");
    expect(send).not.toHaveBeenCalled();
  });

  it("gives up on a hung request after 8 seconds instead of waiting forever", async () => {
    send.mockImplementation(
      (_command: unknown, options: { abortSignal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          options.abortSignal.addEventListener("abort", () => reject(namedError("AbortError")));
        })
    );

    const pending = classifyWithModel("How many jobs were completed today?");
    await vi.advanceTimersByTimeAsync(7_999);
    // One millisecond short of the limit: still waiting, nothing settled.
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual({ ok: false, mode: "system_fallback", reason: TIMED_OUT });
  });

  it("labels a valid model answer as AI and uses the model's classification", async () => {
    // A phrasing the deterministic parser cannot read, so only the model's classification can
    // produce this answer. The control line makes the test fail loudly if the parser ever learns it.
    const question = "Give me a quick pulse check on the team for today.";
    expect(parseDeterministicIntent(question).type).toBe("unsupported");

    send.mockResolvedValue(textResponse(JSON.stringify(validClassification)));
    callRpc.mockResolvedValue(5);

    const result = await runControlledQuery({ question });

    // The classification, then one wording attempt. The mock repeats the classification JSON,
    // which is not a sentence, so the wording check keeps the code's answer.
    expect(send).toHaveBeenCalledTimes(2);
    expect(result.mode).toBe("ai");
    expect(result.wording).toBe("system");
    expect(result.intent).toBe("completed_job_count");
    expect(result.answer).toBe("5 jobs were completed today.");
  });
});
