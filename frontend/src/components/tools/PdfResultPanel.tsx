import { ToolCta } from "./ToolCta";
import type { Tool } from "../../lib/tools/tool-registry";
export function PdfResultPanel({
  filename,
  tool,
}: {
  filename: string;
  tool: Tool;
}) {
  return (
    <aside role="status">
      <p>PDF завантажено: {filename}</p>
      <ToolCta tool={tool} />
    </aside>
  );
}
