import { requireRolePage } from "@/lib/auth/guard";
import { listScopedBranches, listActiveServiceTypes, listTechnicians } from "@/lib/data/orders";
import { CreateOrderForm } from "./create-order-form";

export const dynamic = "force-dynamic";

export default async function NewOrderPage() {
  const profile = await requireRolePage("admin");
  const [branches, serviceTypes, technicians] = await Promise.all([
    listScopedBranches(),
    listActiveServiceTypes(),
    listTechnicians(),
  ]);

  return (
    <CreateOrderForm
      branches={branches}
      serviceTypes={serviceTypes}
      technicians={technicians}
      defaultBranchId={profile.branchId}
      allowBranchSelect={profile.allBranches}
    />
  );
}