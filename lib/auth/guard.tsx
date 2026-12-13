import { redirect } from "next/navigation";
import { getCurrentProfile, roleHomePath, type SessionProfile } from "./session";
import { AppShell } from "@/components/layout/nav";
import { createSupabaseServerClient } from "../supabase/server";
import { selectOne } from "../supabase/typed-select";
import type { UserRole } from "../domain/types";

export async function requireRolePage(role: UserRole): Promise<SessionProfile> {
  const profile = await getCurrentProfile();
  if (!profile) redirect("/login");
  if (profile.role !== role) redirect(roleHomePath(profile.role));
  return profile;
}

export async function branchLabel(profile: SessionProfile): Promise<string> {
  if (profile.allBranches) return "All branches";
  if (!profile.branchId) return "No branch";
  const supabase = await createSupabaseServerClient();
  const data = await selectOne<{ name: string }>(
    supabase.from("branches").select("name").eq("id", profile.branchId).maybeSingle()
  );
  return data?.name ?? "Branch";
}

export function PortalShell({
  profile,
  branch,
  children,
}: {
  profile: SessionProfile;
  branch: string;
  children: React.ReactNode;
}) {
  return (
    <AppShell
      role={profile.role}
      displayName={profile.displayName}
      branchLabel={branch}
      // The WhatsApp service-reply test only works when that feature is switched on.
      hiddenHrefs={
        process.env.WHATSAPP_SERVICE_REPLY_ENABLED?.trim() === "true" ? [] : ["/admin/whatsapp-test"]
      }
    >
      {children}
    </AppShell>
  );
}