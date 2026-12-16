import { ToolLayout } from "../../components/tools/ToolLayout";
import { DocumentToolForm } from "../../components/tools/DocumentToolForm";
import { act } from "../../lib/tools/tool-registry";
import content from "./content/akt-vykonanykh-robit.uk";
export default function ActToolPage() {
  return (
    <ToolLayout tool={act} content={content}>
      <DocumentToolForm tool={act} />
    </ToolLayout>
  );
}
