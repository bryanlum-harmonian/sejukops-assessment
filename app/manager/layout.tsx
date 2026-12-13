import { requireRolePage, branchLabel, PortalShell } from "@/lib/auth/guard";

export const dynamic = "force-dynamic";

export default async function ManagerLayout({ children }: { children: React.ReactNode }) {
  const profile = await requireRolePage("manager");
  const branch = await branchLabel(profile);
  return (
    <PortalShell profile={profile} branch={branch}>
      {children}
    </PortalShell>
  );
}