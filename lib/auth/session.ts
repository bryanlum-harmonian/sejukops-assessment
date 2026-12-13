import { cache } from "react";
import { isSupabaseConfigured } from "../supabase/env";
import { selectOne } from "../supabase/typed-select";
import { createSupabaseServerClient } from "../supabase/server";
import { DomainError, type Profile, type UserRole } from "../domain/types";

export interface SessionProfile extends Profile {
  email: string | null;
}

/**
 * Request-cached authenticated profile. Returns null when signed out; callers
 * decide whether that is a 401 or a redirect. Never trusts client role claims.
 */
export const getCurrentProfile = cache(async (): Promise<SessionProfile | null> => {
  if (!isSupabaseConfigured()) return null;
  const supabase = await createSupabaseServerClient();
  const { data: authData, error } = await supabase.auth.getUser();
  if (error || !authData.user) return null;

  const profile = await selectOne<{
    id: string;
    display_name: string;
    role: UserRole;
    branch_id: string | null;
    all_branches: boolean;
    active: boolean;
  }>(
    supabase
      .from("profiles")
      .select("id, display_name, role, branch_id, all_branches, active")
      .eq("id", authData.user.id)
      .maybeSingle()
  );

  if (!profile || !profile.active) return null;

  return {
    id: profile.id,
    displayName: profile.display_name,
    role: profile.role as UserRole,
    branchId: profile.branch_id,
    allBranches: profile.all_branches,
    active: profile.active,
    email: authData.user.email ?? null,
  };
});

export async function requireProfile(role?: UserRole): Promise<SessionProfile> {
  const profile = await getCurrentProfile();
  if (!profile) {
    throw new DomainError("UNAUTHENTICATED", "Sign in required.");
  }
  if (role && profile.role !== role) {
    throw new DomainError("FORBIDDEN", `This area requires the ${role} role.`);
  }
  return profile;
}

/** Branch scope check for server-side filters. Null means caller's full scope. */
export function profileCanAccessBranch(profile: Profile, branchId: string): boolean {
  return profile.allBranches || profile.branchId === branchId;
}

export function roleHomePath(role: UserRole): string {
  switch (role) {
    case "admin":
      return "/admin/orders";
    case "technician":
      return "/technician/jobs";
    case "manager":
      return "/manager/review";
  }
}

/** Map Postgres RPC detail/error codes into typed domain errors for UI. */
export function mapRpcError(error: { message?: string; details?: string; code?: string }): DomainError {
  const raw = `${error.message ?? ""} ${error.details ?? ""}`;
  const codeMatch = raw.match(/\b(UNAUTHENTICATED|FORBIDDEN|NOT_FOUND|VALIDATION|CONFLICT|UNAVAILABLE)\b/);
  const code = (codeMatch?.[1] as DomainError["code"] | undefined) ??
    (error.code === "42501" ? "FORBIDDEN" : "UNAVAILABLE");
  const known = codeMatch !== null;
  const message = known
    ? (error.message ?? "The request could not be completed.").replace(/^.*?:\s*/, "")
    : "The request could not be completed. Please try again.";
  return new DomainError(code, message);
}