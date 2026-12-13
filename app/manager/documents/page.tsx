import { requireRolePage } from "@/lib/auth/guard";
import { getAiProviderStatus } from "@/lib/ai/provider";
import { PageHeader } from "@/components/ui/primitives";
import { DocumentExtractor } from "./document-extractor";

export const dynamic = "force-dynamic";

export default async function DocumentsPage() {
  await requireRolePage("manager");
  const status = getAiProviderStatus();

  return (
    <div>
      <PageHeader
        eyebrow="Manager Portal"
        title="AI Document Understanding"
        description="Upload a service form, invoice or report. The AI reads the customer name, service type, service details, amount and date into a preview you can check and edit. Nothing is saved."
      />
      <DocumentExtractor aiConfigured={status.configured} />
    </div>
  );
}