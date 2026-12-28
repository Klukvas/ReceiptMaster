import type { DocumentRequestBody, Order, Receipt } from "../../lib/api";
import { documentOf } from "../../lib/document-types";
import { buildActDetails, type ActForm } from "../../lib/document-details";
import type { DocumentConfig } from "../../lib/document-config";
import { isTemplateAllowed } from "../../lib/subscriptionApi";
import type { RunWithPlan } from "./useIssuePlan";
import type { RepeatDocument } from "./useRepeatPreview";

type Preparation = { order: Order; act: ActForm };
type Source =
  | { repeat: () => Promise<Preparation> }
  | {
      readDraft: () => Promise<Order>;
      confirm: (id: string) => Promise<Order>;
      act: ActForm;
    };
type Generation = {
  source: Source;
  runWithPlan: RunWithPlan;
  read: (id: string) => Promise<Order>;
  create: (orderId: string, body: DocumentRequestBody) => Promise<Receipt>;
  documents: readonly RepeatDocument[];
  templates: Record<RepeatDocument, string>;
};

export async function confirmDraft(
  order: Order,
  confirm: (id: string) => Promise<Order>,
  read: Generation["read"],
): Promise<Order> {
  if (order.status === "confirmed") return order;
  if (order.status !== "draft") throw new Error("errors.orderCannotBeModified");
  try {
    return await confirm(order.id);
  } catch (error) {
    // Includes a lost successful response and a concurrent "already confirmed".
    const fresh = await read(order.id);
    if (fresh.status === "confirmed") return fresh;
    throw error;
  }
}

function documentBody(
  type: RepeatDocument,
  act: ActForm,
  template: string,
  retry: boolean,
): DocumentRequestBody {
  // A failed row has a frozen candidate. Empty details retry it unchanged.
  if (retry) return { type, details: {} };
  const overrides = { templateId: template as DocumentConfig["templateId"] };
  if (type === "invoice") return { type, overrides };
  const built = buildActDetails(act);
  return { type, overrides, details: built.ok ? built.value : {} };
}

/** Repeat creates a confirmed copy atomically. A draft can take several reads/edits first. */
async function prepare({ source, runWithPlan, read }: Generation) {
  if ("repeat" in source) return runWithPlan(null, source.repeat);
  const draft = await source.readDraft();
  const order = await runWithPlan("invoice", () => confirmDraft(draft, source.confirm, read));
  if (order) return { order, act: source.act };
}

export async function issueDocuments(generation: Generation) {
  const { runWithPlan, read, create, documents, templates } = generation;
  const prepared = await prepare(generation);
  if (!prepared) return;
  const { order, act } = prepared;
  let current = order;
  for (const type of documents) {
    const existing = documentOf(current, type);
    if (existing && existing.status !== "failed") continue;
    try {
      const created = await runWithPlan(type, (status) => {
        const selected = templates[type];
        const template = isTemplateAllowed(status, selected) ? selected : "standard";
        return create(order.id, documentBody(type, act, template, !!existing));
      });
      if (!created) return { order, failure: null, blocked: type };
    } catch (error) {
      // Never replay a POST in this catch. A later explicit retry starts with a fresh GET.
      const fresh = await read(order.id).catch(() => undefined);
      const row = fresh && documentOf(fresh, type);
      if (!fresh || !row || row.status === "failed" || row.status === "void")
        return { order, failure: { type, error } };
      current = fresh;
    }
  }
  return { order, failure: null };
}
