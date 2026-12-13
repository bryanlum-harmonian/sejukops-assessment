"use client";

import { useEffect } from "react";

/**
 * Keeps the dashboard filter honest: typing a custom date selects "Custom range", and choosing a
 * named period clears the custom dates, so Apply always shows what the form says.
 */
export function PeriodSync() {
  useEffect(() => {
    const period = document.getElementById("period");
    const start = document.getElementById("startDate");
    const end = document.getElementById("endDate");
    if (
      !(period instanceof HTMLSelectElement) ||
      !(start instanceof HTMLInputElement) ||
      !(end instanceof HTMLInputElement)
    ) {
      return;
    }
    const onDate = () => {
      if (start.value || end.value) period.value = "custom";
    };
    const onPeriod = () => {
      if (period.value !== "custom") {
        start.value = "";
        end.value = "";
      }
    };
    start.addEventListener("input", onDate);
    end.addEventListener("input", onDate);
    period.addEventListener("change", onPeriod);
    return () => {
      start.removeEventListener("input", onDate);
      end.removeEventListener("input", onDate);
      period.removeEventListener("change", onPeriod);
    };
  }, []);
  return null;
}
