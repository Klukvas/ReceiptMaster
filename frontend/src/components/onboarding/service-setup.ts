import {
  ordersApi,
  recipientsApi,
  productsApi,
  settingsApi,
  type CompanyInfo,
  type Product,
  type Recipient,
  type Order,
} from "../../lib/api";
import { inferTaxIdKind, normalizeIban } from "../../lib/ua-requisites";
import type { ActForm } from "../../lib/document-details";
import { createItem } from "../products/create-item";
import { serviceFields, serviceUpdate } from "../products/product-update";
import { isService } from "../products/item-kind";
import type { RecipientData } from "./steps/FirstRecipientStep";
import { findDraftOrder } from "./find-draft-order";
import {
  EMPTY_STEP,
  ensureDraftOrder,
  isUncertainWrite,
  orderCreateBody,
  recipientCreateBody,
  recipientUpdate,
  saveEntityStep,
  type EntityStep,
  type RecipientCreateBody,
  type DraftOrderAttempt,
} from "./onboarding-entities";

/** The draft lines the wizard itself wrote (or may have written) under one create key. */
type DraftSeen = { readonly key: string; readonly snaps: readonly string[] };

export const initialService = {
  step: 0,
  seller: {
    companyName: "",
    companyTaxId: "",
    companyIban: "",
    companyBankName: "",
    companySwift: "",
    companyVatPayer: false,
    companyVatId: "",
  },
  client: { name: "", phone: "", email: "" } as RecipientData,
  name: "",
  price: "",
  signatory: { companySignatoryName: "", companySignatoryPosition: "" },
  act: { from: "", to: "", contractRef: "", completionText: "" } as ActForm,
  recipient: EMPTY_STEP as EntityStep<Recipient, RecipientCreateBody>,
  product: EMPTY_STEP as EntityStep<Product, ReturnType<typeof serviceFields>>,
  attempt: null as DraftOrderAttempt | null,
  draftSeen: null as DraftSeen | null,
  // Freeze the exact intent before confirmation, including whether the user chose invoice only.
  issuing: null as null | { withAct: boolean },
  finishing: false,
};

export type ServiceSetup = typeof initialService;
export type UpdateSetup = (patch: Partial<ServiceSetup>) => void;
export const readOrder = async (id: string) =>
  (await ordersApi.getById(id)).data;

/** The server holds something the wizard did not write: the person decides what to do. */
export class SetupConflict extends Error {
  readonly fallback: string;

  constructor(key: string, fallback: string) {
    super(key);
    this.fallback = fallback;
  }
}

const changedOutside = () =>
  new SetupConflict(
    "services.changedOutside",
    "This draft, the client or your company details were changed outside setup. Check the updated values and confirm again.",
  );

const editedElsewhere = () =>
  new SetupConflict(
    "services.draftEditedElsewhere",
    "This draft was changed in Orders and no longer fits this setup. Open it in Orders to issue documents.",
  );

type LineFields = Pick<
  Order["items"][number],
  "product_id" | "product_name" | "unit_price_cents" | "qty"
>;

const snapshot = (recipientId: string, lines: readonly LineFields[]) =>
  JSON.stringify([
    recipientId,
    lines.map((line) => [
      line.product_id,
      line.product_name,
      line.unit_price_cents,
      line.qty,
    ]),
  ]);

export const draftSnapshot = (order: Order) =>
  snapshot(order.recipient_id, order.items);

/** What a create (or the wizard's update) makes of this product and client. */
const intendedDraft = (product: Product, recipient: Recipient) =>
  snapshot(recipient.id, [
    {
      product_id: product.id,
      product_name: product.name,
      unit_price_cents: product.sale_price_cents,
      qty: 1,
    },
  ]);

/** The one service line the wizard can show, or nothing when the draft no longer fits. */
const singleLine = (order: Order) => {
  const [line] = order.items;
  return order.items.length === 1 && line.qty === 1 && isService(line)
    ? line
    : undefined;
};

const centsToInput = (cents: number) => String(cents / 100);

const clientOf = (recipient: Recipient): RecipientData => ({
  name: recipient.name,
  email: recipient.email ?? "",
  phone: recipient.phone ?? "",
});

const clientKey = (client: RecipientData) =>
  JSON.stringify(recipientCreateBody(client));

const sellerOf = (info: CompanyInfo): ServiceSetup["seller"] => ({
  companyName: info.companyName ?? "",
  companyTaxId: info.companyTaxId ?? "",
  companyIban: info.companyIban ?? "",
  companyBankName: info.companyBankName ?? "",
  companySwift: info.companySwift ?? "",
  companyVatPayer: !!info.companyVatPayer,
  companyVatId: info.companyVatId ?? "",
});

// Compared the way saveSeller writes them, so formatting alone is not a change.
const sellerKey = (seller: ServiceSetup["seller"]) =>
  JSON.stringify([
    seller.companyName.trim(),
    seller.companyTaxId.trim(),
    normalizeIban(seller.companyIban),
    seller.companyBankName.trim(),
    seller.companySwift.trim().toUpperCase(),
    seller.companyVatPayer,
    seller.companyVatPayer ? seller.companyVatId.trim() : "",
  ]);

export async function saveSeller({ seller }: ServiceSetup) {
  const taxId = seller.companyTaxId.trim();
  await settingsApi.updateCompanyInfo({
    companyName: seller.companyName.trim(),
    companyTaxId: taxId,
    companyTaxIdKind: inferTaxIdKind(taxId),
    companyIban: normalizeIban(seller.companyIban),
    companyBankName: seller.companyBankName.trim(),
    companySwift: seller.companySwift.trim().toUpperCase(),
    companyVatPayer: seller.companyVatPayer,
    companyVatId: seller.companyVatPayer ? seller.companyVatId.trim() : null,
  });
  await settingsApi.updateTemplateSettings("standard");
}

export function saveClient(get: () => ServiceSetup, set: UpdateSetup) {
  const { client } = get();
  return saveEntityStep(
    {
      get: () => get().recipient,
      set: (recipient) => set({ recipient }),
    },
    {
      target: "recipient",
      isSkipped: false,
      uncertain: isUncertainWrite,
      body: () => recipientCreateBody(client),
      update: (saved, fields) => recipientUpdate(saved, client, fields),
      sendCreate: async ({ body, key }) =>
        (await recipientsApi.create(body, { idempotencyKey: key })).data,
      sendUpdate: async (id, patch) =>
        (await recipientsApi.update(id, patch)).data,
    },
  );
}

/** Puts the server's draft into the form and stops: the person reviews it before going on. */
async function refreshFromDraft(order: Order, data: ServiceSetup) {
  const line = singleLine(order);
  if (!line) throw editedElsewhere();
  const recipient =
    order.recipient_id === data.recipient.id
      ? undefined
      : (await recipientsApi.getById(order.recipient_id)).data;
  return {
    name: line.product_name,
    price: centsToInput(line.unit_price_cents),
    ...(recipient && {
      recipient: { id: recipient.id, saved: recipient, status: "saved" as const },
      client: clientOf(recipient),
    }),
    draftSeen: { key: data.attempt?.key ?? "", snaps: [draftSnapshot(order)] },
    issuing: null,
  };
}

/**
 * Applies the wizard's own edits to its draft. Only a draft that still holds what the wizard
 * wrote is rewritten; anything else was edited outside and is shown instead of overwritten.
 */
export async function syncDraft(
  order: Order,
  get: () => ServiceSetup,
  set: UpdateSetup,
) {
  const data = get();
  const product = data.product.saved;
  const recipient = data.recipient.saved;
  if (!product || !recipient) throw new Error("errors.requiredFieldMissing");
  const key = data.attempt?.key ?? "";
  const intended = intendedDraft(product, recipient);
  const current = draftSnapshot(order);
  if (current === intended) {
    set({ draftSeen: { key, snaps: [intended] } });
    return order;
  }
  const seen = data.draftSeen?.key === key ? data.draftSeen.snaps : [];
  if (!seen.includes(current)) {
    set(await refreshFromDraft(order, data));
    throw changedOutside();
  }
  if (order.status !== "draft") throw new Error("errors.orderCannotBeModified");
  // A lost response may still have applied this PATCH: remember it as ours before sending.
  set({ draftSeen: { key, snaps: [...seen, intended] } });
  const updated = (
    await ordersApi.update(order.id, {
      recipientId: recipient.id,
      items: [
        {
          productId: product.id,
          qty: 1,
          unitPriceCents: product.sale_price_cents,
        },
      ],
    })
  ).data;
  if (draftSnapshot(updated) !== intended)
    throw new Error("errors.orderCannotBeModified");
  set({ draftSeen: { key, snaps: [intended] } });
  return updated;
}

/**
 * Right before confirming: the documents copy the server's draft, client and seller, so they
 * must match the review. A difference is shown with the server's values and needs a new click.
 */
export async function verifyDraft(
  id: string,
  get: () => ServiceSetup,
  set: UpdateSetup,
): Promise<Order> {
  const order = await readOrder(id);
  const [recipient, company] = await Promise.all([
    recipientsApi.getById(order.recipient_id).then(({ data }) => data),
    settingsApi.getCompanyInfo().then(({ data }) => data.data),
  ]);
  const data = get();
  const line = singleLine(order);
  if (!line) throw editedElsewhere();
  const lineChanged =
    order.recipient_id !== data.recipient.id ||
    line.product_name !== data.name.trim() ||
    line.unit_price_cents !== serviceFields(data.name, data.price).sale_price_cents;
  const clientChanged =
    recipient.id !== data.recipient.id ||
    clientKey(clientOf(recipient)) !== clientKey(data.client);
  const seller = sellerOf(company);
  const sellerChanged = sellerKey(seller) !== sellerKey(data.seller);
  if (!lineChanged && !clientChanged && !sellerChanged) return order;
  set({
    ...(lineChanged && {
      name: line.product_name,
      price: centsToInput(line.unit_price_cents),
    }),
    ...(clientChanged && {
      recipient: { id: recipient.id, saved: recipient, status: "saved" as const },
      client: clientOf(recipient),
    }),
    ...(sellerChanged && { seller }),
    draftSeen: { key: data.attempt?.key ?? "", snaps: [draftSnapshot(order)] },
    issuing: null,
  });
  throw changedOutside();
}

export async function saveService(
  get: () => ServiceSetup,
  set: UpdateSetup,
  session: string | null,
) {
  const { name, price } = get();
  await saveEntityStep(
    {
      get: () => get().product,
      set: (product) => set({ product }),
    },
    {
      target: "product",
      isSkipped: false,
      uncertain: isUncertainWrite,
      body: () => serviceFields(name, price),
      update: (saved, fields) => serviceUpdate(saved, name, price, fields),
      sendCreate: async ({ body, key }) => (await createItem(body, key)).data,
      sendUpdate: async (id, patch) =>
        (await productsApi.update(id, patch)).data,
    },
  );
  const { product, recipient, attempt } = get();
  const body = orderCreateBody(product.saved, recipient.saved);
  if (!body || !product.saved || !recipient.saved)
    throw new Error("errors.requiredFieldMissing");
  const intended = intendedDraft(product.saved, recipient.saved);
  return ensureDraftOrder(
    session,
    attempt,
    body,
    async ({ body, key }) =>
      (await ordersApi.create(body, { idempotencyKey: key })).data.id,
    undefined,
    async (id) => {
      await syncDraft(await readOrder(id), get, set);
    },
    // A new key creates the draft from the current product: that is what it will hold.
    (next) =>
      set({
        attempt: next,
        ...(get().draftSeen?.key !== next.key && {
          draftSeen: { key: next.key, snaps: [intended] },
        }),
      }),
    findDraftOrder,
  );
}
