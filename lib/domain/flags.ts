/** The supervisor's alert names, in the brief's words. */
export function flagTitle(ruleCode: string): string {
  if (ruleCode === "PRICE_VARIANCE") return "Final amount much higher than quoted price";
  if (ruleCode === "NO_PHOTO") return "Job done but no photos uploaded";
  return ruleCode.replaceAll("_", " ").toLowerCase();
}
