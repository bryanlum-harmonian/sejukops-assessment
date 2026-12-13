import { describe, expect, it } from "vitest";
import { competitionRanks } from "@/lib/domain/rank";

describe("leaderboard ranking (T12: ties and zeros)", () => {
  it("gives tied technicians the same rank and skips the next one", () => {
    expect(competitionRanks([5, 3, 3, 1])).toEqual([1, 2, 2, 4]);
    expect(competitionRanks([4, 4, 4])).toEqual([1, 1, 1]);
    expect(competitionRanks([3, 3, 2, 0, 0])).toEqual([1, 1, 3, 4, 4]);
  });

  it("ranks everyone first when nobody completed a job", () => {
    expect(competitionRanks([0, 0, 0, 0])).toEqual([1, 1, 1, 1]);
  });

  it("handles one technician and no technicians", () => {
    expect(competitionRanks([2])).toEqual([1]);
    expect(competitionRanks([])).toEqual([]);
  });

  it("does not depend on the order of the input", () => {
    expect(competitionRanks([1, 3, 3, 5])).toEqual([4, 2, 2, 1]);
  });
});
