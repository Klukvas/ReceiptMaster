import { ToolLayout } from "../../components/tools/ToolLayout";
import { DocumentToolForm } from "../../components/tools/DocumentToolForm";
import { receipt } from "../../lib/tools/tool-registry";
import content from "./content/tovarnyi-chek.uk";
export default function SalesReceiptToolPage() {
  return (
    <ToolLayout tool={receipt} content={content}>
      <p>Товарний чек не є фіскальним документом і не замінює чек РРО/ПРРО.</p>
      <DocumentToolForm tool={receipt} />
    </ToolLayout>
  );
}
