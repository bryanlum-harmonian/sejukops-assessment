import { describe, expect, it } from "vitest";
import { isStaleDeploymentError } from "@/lib/client/errors";

describe("stale deployment detection", () => {
  it("recognizes the Next.js missing Server Action error", () => {
    const error = new Error(
      'Server Action "40bf86620f726441b1e0291e117161da2566b25e81" was not found on the server.'
    );
    error.name = "UnrecognizedActionError";
    expect(isStaleDeploymentError(error)).toBe(true);
    expect(isStaleDeploymentError(new Error("Failed to find Server Action"))).toBe(true);
  });

  it("does not treat ordinary auth or network errors as stale deployments", () => {
    expect(isStaleDeploymentError(new Error("Invalid email or password."))).toBe(false);
    expect(isStaleDeploymentError(new Error("NetworkError when attempting to fetch resource."))).toBe(false);
    expect(isStaleDeploymentError(null)).toBe(false);
    expect(isStaleDeploymentError("UnrecognizedActionError")).toBe(false);
  });
});