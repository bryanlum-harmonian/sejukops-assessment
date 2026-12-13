import { requireRolePage } from "@/lib/auth/guard";
import { getAiProviderStatus } from "@/lib/ai/provider";
import { AssistantChat } from "./assistant-chat";
import { PageHeader } from "@/components/ui/primitives";

export const dynamic = "force-dynamic";

export default async function AssistantPage() {
  await requireRolePage("manager");
  const status = getAiProviderStatus();

  return (
    <div>
      <PageHeader
        eyebrow="Manager Portal"
        title="Operations Query Window"
        description="Ask about completed jobs and workload in plain English. Answers use only the records for your branches."
      />
      <AssistantChat aiConfigured={status.configured} />
    </div>
  );
}