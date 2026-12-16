import { ToolLayout } from "../../components/tools/ToolLayout";
import { DocumentToolForm } from "../../components/tools/DocumentToolForm";
import { waybill } from "../../lib/tools/tool-registry";
import content from "./content/vydatkova-nakladna.uk";
export default function WaybillToolPage() {
  return (
    <ToolLayout tool={waybill} content={content}>
      <DocumentToolForm tool={waybill} />
    </ToolLayout>
  );
}
