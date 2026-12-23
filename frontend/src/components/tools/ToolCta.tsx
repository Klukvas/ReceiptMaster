import { Link } from "react-router-dom";
import { useBilling } from "../../providers/BillingProvider";
import type { Tool } from "../../lib/tools/tool-registry";

// With billing on, every tool offers the 14-day Start trial; its conditions are in the terms
// and on /uk/it-fop. Without billing there is no trial, so the tool's own label stays.
const TRIAL_LABEL = "Збережіть реквізити — 14 днів Start безкоштовно";
// The advertising law wants the key conditions next to the offer itself, not only behind a link.
const TRIAL_CONDITIONS =
  "Без картки й автоматичного списання, один раз на людину; після 14 днів — тариф Free.";
const TRIAL_TERMS_PATH = "/uk/it-fop#trial";

export function ToolCta({ tool }: { tool: Tool }) {
  const { billingEnabled } = useBilling();
  if (billingEnabled) {
    return (
      <>
        <Link className="font-semibold underline" to="?auth=register&plan=start">
          {TRIAL_LABEL}
        </Link>
        <small className="mt-1 block">
          {TRIAL_CONDITIONS} <Link to={TRIAL_TERMS_PATH}>Умови</Link>
        </small>
      </>
    );
  }
  return (
    <Link className="font-semibold underline" to="?auth=register">
      {tool.ctaLabel + (tool.cta === "start" ? " — зареєструйтеся" : "")}
    </Link>
  );
}
