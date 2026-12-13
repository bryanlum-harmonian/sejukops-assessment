/**
 * Detect the Next.js Server Action mismatch that occurs when a tab was loaded
 * before a newer deployment replaced the action IDs.
 */
export function isStaleDeploymentError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = "name" in error ? String(error.name) : "";
  const message = "message" in error ? String(error.message) : "";
  return (
    name === "UnrecognizedActionError" ||
    message.includes("Failed to find Server Action") ||
    message.includes("was not found on the server")
  );
}