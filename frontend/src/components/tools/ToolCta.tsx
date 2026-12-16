import { Link } from "react-router-dom";
import { useBilling } from "../../providers/BillingProvider";
import type { Tool } from "../../lib/tools/tool-registry";

export function ToolCta({ tool }: { tool: Tool }) {
  const { billingEnabled } = useBilling();
  const showStartOffer = tool.cta === "start";
  return (
    <Link
      className="font-semibold underline"
      to={
        showStartOffer && billingEnabled
          ? "?auth=register&plan=start"
          : "?auth=register"
      }
    >
      {showStartOffer
        ? "Рахунок + акт щомісяця в 1 клік — " +
          (billingEnabled ? "Start" : "зареєструйтеся")
        : "Рахунки з автонумерацією і збереженими клієнтами — безкоштовно"}
    </Link>
  );
}
