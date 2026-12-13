import { describe, expect, it } from "vitest";
import { queryOptional, queryRows } from "@/lib/data/rpc";

describe("Supabase query helpers", () => {
  it("treats an absent optional one-to-one row as null, not a route-level 404", async () => {
    const absent = Promise.resolve({ data: null, error: null });
    await expect(queryOptional(absent)).resolves.toBeNull();
  });

  it("keeps a missing required row as NOT_FOUND", async () => {
    const absent = Promise.resolve({ data: null, error: null });
    await expect(queryRows(absent)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("still surfaces errors from optional reads", async () => {
    const failed = Promise.resolve({
      data: null,
      error: { message: "FORBIDDEN: permission denied", code: "42501" },
    });
    await expect(queryOptional(failed)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});