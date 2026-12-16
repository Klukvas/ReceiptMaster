import { ToolLayout } from "../../components/tools/ToolLayout";
import { DocumentToolForm } from "../../components/tools/DocumentToolForm";
import { quote } from "../../lib/tools/tool-registry";
import content from "./content/komertsiyna-propozytsiya.uk";
export default function QuoteToolPage() {
  return (
    <ToolLayout tool={quote} content={content}>
      <DocumentToolForm tool={quote} />
    </ToolLayout>
  );
}
