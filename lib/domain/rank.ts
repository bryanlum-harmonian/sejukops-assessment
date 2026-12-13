/**
 * Standard competition ranking for the technician leaderboard: people with the same count share a rank
 * and the next rank skips ahead ("1, 1, 3"). The rank is 1 plus the number of people with strictly more,
 * so it does not depend on the order of the input, and a period with no completions ranks everyone 1.
 */
export function competitionRanks(counts: readonly number[]): number[] {
  return counts.map((count) => 1 + counts.filter((other) => other > count).length);
}
