import { ToolLayout } from "../../components/tools/ToolLayout";
import { DocumentToolForm } from "../../components/tools/DocumentToolForm";
import { fop } from "../../lib/tools/tool-registry";
import content from "./content/invoice-fop.uk";
export default function InvoiceFopToolPage() {
  return (
    <ToolLayout tool={fop} content={content}>
      <p>
        Для ФОП, які не є платниками ПДВ. Заповнюйте поля латиницею. Інвойс буде
        англійською мовою.
      </p>
      <DocumentToolForm tool={fop} />
    </ToolLayout>
  );
}
