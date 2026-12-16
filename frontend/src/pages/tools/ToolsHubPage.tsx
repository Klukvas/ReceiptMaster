import { ToolLayout } from "../../components/tools/ToolLayout";
import { hub } from "../../lib/tools/tool-registry";
export default function ToolsHubPage() {
  return <ToolLayout tool={hub} />;
}
