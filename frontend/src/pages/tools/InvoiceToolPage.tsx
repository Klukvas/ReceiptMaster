import { ToolLayout } from "../../components/tools/ToolLayout";
import { DocumentToolForm } from "../../components/tools/DocumentToolForm";
import { invoice } from "../../lib/tools/tool-registry";
import content from "./content/rakhunok-na-oplatu.uk";
export default function InvoiceToolPage() {
  return (
    <ToolLayout tool={invoice} content={content}>
      <DocumentToolForm tool={invoice} />
    </ToolLayout>
  );
}
