import { useTemplateChoice } from "../../hooks/useTemplateChoice";

export function useIssueTemplates(standard = false) {
  const invoice = useTemplateChoice("invoice");
  const act = useTemplateChoice("act");
  const pick = (choice: typeof invoice) =>
    (standard && choice.options.find(({ id }) => id === "standard")?.id) ||
    choice.selectedId ||
    "standard";
  return {
    loading: invoice.isLoading || act.isLoading,
    templates: { invoice: pick(invoice), act: pick(act) },
  };
}
