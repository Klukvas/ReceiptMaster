import axios from "axios";
import { newIdempotencyKey } from "../../lib/idempotency-key";
import type {
  Product,
  Recipient,
  UpdateProductRequest,
  UpdateRecipientRequest,
} from "../../lib/api";
import {
  buildProductUpdate,
  toProductFields,
  type ProductFormValues,
} from "../products/product-update";
import { inferTaxIdKind, normalizeIban } from "../../lib/ua-requisites";
import type { CompanyData } from "./steps/CompanyInfoStep";
import type { ProductData } from "./steps/FirstProductStep";
import type { RecipientData } from "./steps/FirstRecipientStep";

export type SaveStatus = "idle" | "saving" | "saved" | "ambiguous" | "error";

/** A create sent with an Idempotency-Key whose outcome is not settled yet. */
export type PendingCreate<TBody> = {
  readonly key: string;
  readonly body: TBody;
  /** When the key was first sent (client clock). Absent on snapshots saved before it existed. */
  readonly at?: number;
};

// The server forgets an Idempotency-Key 24 h after it stored it; a later replay creates a
// second record. Stop replaying well before that, with room for clock drift.
export const REPLAY_WINDOW_MS = 20 * 60 * 60 * 1000;

export type StaleTarget = "order" | "recipient" | "product";

/** An unknown age (legacy snapshot, clock moved back) is treated as too old to replay. */
export function isStaleAttempt(
  pending: { readonly at?: number },
  now = Date.now(),
): boolean {
  const age = typeof pending.at === "number" ? now - pending.at : NaN;
  return !(age >= 0 && age < REPLAY_WINDOW_MS);
}

/** An unanswered create is too old to replay safely: the person must check and decide. */
export class StaleCreate extends Error {
  readonly target: StaleTarget;

  constructor(target: StaleTarget) {
    super("errors.staleCreate");
    this.target = target;
  }
}

export const newPending = <TBody>(body: TBody): PendingCreate<TBody> => ({
  key: newIdempotencyKey(),
  body,
  at: Date.now(),
});

/**
 * What the onboarding knows about the entity one step creates: the server's
 * copy once a create succeeded (`id`, `saved`), or the exact request to repeat
 * (`pending`) while the outcome of a create is unknown.
 */
export type EntityStep<TSaved, TBody> = {
  readonly id?: string;
  readonly saved?: TSaved;
  readonly pending?: PendingCreate<TBody>;
  /** A PATCH may have committed even if we still hold the previous server copy. */
  readonly retryFields?: readonly string[];
  readonly status: SaveStatus;
};

export type ProductCreateBody = Omit<
  Product,
  "id" | "created_at" | "updated_at" | "kind"
>;
export type RecipientCreateBody = Omit<
  Recipient,
  "id" | "created_at" | "updated_at"
>;

export const EMPTY_STEP = { status: "idle" } as const;

export const isBlank = (value: string): boolean => value.trim() === "";

export const hasChanges = (update: object): boolean =>
  Object.keys(update).length > 0;

// A gateway answered for a backend it could not hear from: the create may
// have been committed, exactly as when no response arrived at all.
const GATEWAY_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

/** True when the server may or may not have applied the request. */
export const isUnconfirmedFailure = (error: unknown): boolean =>
  axios.isAxiosError(error) &&
  (error.response === undefined || GATEWAY_STATUSES.has(error.response.status));

export function isUncertainWrite(error: unknown) {
  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  return !status || status === 408 || status >= 500;
}

export type SentRequisites = { readonly taxId: boolean; readonly iban: boolean };

// An earlier save may have committed even if its response was lost. Keep
// tracking the field across clears and refusals, including on legacy restores.
export function sentRequisitesFor(
  company?: Partial<CompanyData>,
  previous?: SentRequisites,
): SentRequisites {
  const named = !!company?.companyName?.trim();
  return {
    taxId: !!previous?.taxId || (named && !!company?.companyTaxId?.trim()),
    iban: !!previous?.iban || (named && !!company?.companyIban?.trim()),
  };
}

export function companyStepUpdate(
  { companyTaxId, companyIban, ...company }: CompanyData,
  sent: SentRequisites,
) {
  const hasName = !!company.companyName.trim();
  const taxId = companyTaxId.trim();
  const iban = normalizeIban(companyIban.trim());
  return {
    ...(hasName && company),
    ...((taxId ? hasName : sent.taxId) && {
      companyTaxId: taxId,
      companyTaxIdKind: inferTaxIdKind(taxId),
    }),
    ...((iban ? hasName : sent.iban) && { companyIban: iban }),
  };
}

const toProductValues = (data: ProductData): ProductFormValues => ({
  name: data.name,
  purchase_price_cents: data.purchase_price,
  sale_price_cents: data.sale_price,
  quantity: String(parseInt(data.quantity, 10) || 0),
  currency: "UAH",
  supplier_id: "",
});

export const productCreateBody = (data: ProductData): ProductCreateBody => {
  const { name, purchase_price_cents, sale_price_cents, quantity, currency } =
    toProductFields(toProductValues(data));
  return { name, purchase_price_cents, sale_price_cents, quantity, currency };
};

/** Changed fields only; a changed quantity carries the stock it replaces. */
export const productUpdate = (
  saved: Product,
  data: ProductData,
  retryFields?: readonly string[],
): UpdateProductRequest =>
  buildProductUpdate(saved, toProductValues(data), saved.quantity, retryFields);

export const orderCreateBody = (
  product: Product | undefined,
  recipient: Recipient | undefined,
) =>
  product &&
  (("kind" in product && product.kind === "service") ||
    product.quantity >= 1) &&
  recipient
    ? { recipientId: recipient.id, items: [{ productId: product.id, qty: 1 }] }
    : undefined;

export type DraftOrderAttempt = PendingCreate<
  NonNullable<ReturnType<typeof orderCreateBody>>
> & {
  readonly id?: string;
  readonly refused?: boolean;
  /** Unanswered past the replay window and not found among drafts: never resent. */
  readonly stale?: boolean;
};

function readDraftOrderAttempt(key: string): DraftOrderAttempt | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (
      typeof saved?.key === "string" &&
      typeof saved.body?.recipientId === "string" &&
      Array.isArray(saved.body.items) &&
      saved.body.items.length === 1 &&
      typeof saved.body.items[0]?.productId === "string" &&
      saved.body.items[0].qty === 1 &&
      (saved.id === undefined || typeof saved.id === "string") &&
      (saved.at === undefined || typeof saved.at === "number") &&
      (saved.refused === undefined || typeof saved.refused === "boolean")
    )
      return saved;
  } catch {
    /* Continue with the in-memory attempt when storage is unavailable. */
  }
  return null;
}

export function storeDraftOrderAttempt(
  key: string,
  attempt: DraftOrderAttempt | null,
) {
  try {
    if (attempt) sessionStorage.setItem(key, JSON.stringify(attempt));
    else sessionStorage.removeItem(key);
  } catch {
    /* The ref still covers retries in this mount. */
  }
}

// Older wizard snapshots may still contain the refusal that preceded a new POST.
// Prefer a known id, then the live attempt. A refusal only settles its own key.
function restoreDraftAttempt(
  previous: DraftOrderAttempt | null,
  saved: DraftOrderAttempt | null,
) {
  if (!saved || previous?.id) return previous;
  if (!previous || saved.id || previous.refused || saved.key === previous.key)
    return saved;
  return previous;
}

/**
 * Keep the same body and key until an uncertain create gets a definitive response.
 * Past the replay window the key may be forgotten by the server: the attempt only adopts
 * a single matching draft from `findExisting`, otherwise it comes back `stale` and is
 * never resent. The caller asks the person to check Orders and start anew explicitly.
 */
export async function ensureDraftOrder(
  session: string | null,
  previous: DraftOrderAttempt | null,
  body: ReturnType<typeof orderCreateBody>,
  create: (attempt: DraftOrderAttempt) => Promise<string>,
  onRefused?: () => void,
  reconcile?: (id: string, body: DraftOrderAttempt["body"]) => Promise<void>,
  onAttempt?: (attempt: DraftOrderAttempt) => void,
  findExisting?: (attempt: DraftOrderAttempt) => Promise<string | undefined>,
): Promise<DraftOrderAttempt | null> {
  if (!session) return null;
  const stored = restoreDraftAttempt(previous, readDraftOrderAttempt(session));
  const persist = (attempt: DraftOrderAttempt) => {
    storeDraftOrderAttempt(session, attempt);
    onAttempt?.(attempt);
  };
  const attempt =
    stored && !stored.refused ? stored : body ? newPending(body) : null;
  if (!attempt) return null;
  let result: DraftOrderAttempt = attempt;
  if (!result.id && isStaleAttempt(result)) {
    const found = await findExisting?.(result).catch(() => undefined);
    if (!found) {
      result = { ...result, stale: true };
      persist(result);
      return result;
    }
    result = { ...result, id: found, stale: undefined };
  }
  if (!result.id) {
    persist(result);
    try {
      result = { ...result, id: await create(result) };
    } catch (error) {
      if (isUncertainWrite(error)) return result;
      result = { ...result, refused: true };
      persist(result);
      onRefused?.();
      return result;
    }
  }
  persist(result);
  // Settle a lost POST with its original key first. Only the resulting draft may be edited.
  if (result.id && body && reconcile && stored && !stored.refused) {
    await reconcile(result.id, body);
    result = { ...result, body };
    persist(result);
  }
  return result;
}

export const recipientCreateBody = (
  data: RecipientData,
): RecipientCreateBody => ({
  name: data.name.trim(),
  email: data.email.trim() || undefined,
  phone: data.phone.trim() || undefined,
});

/** Include uncertain fields even when reverted. A cleared email or phone is sent as null. */
export const recipientUpdate = (
  saved: Recipient,
  data: RecipientData,
  retryFields: readonly string[] = [],
): UpdateRecipientRequest => {
  const next = recipientCreateBody(data);
  const differs = (field: keyof typeof next) =>
    retryFields.includes(field) ||
    (next[field] ?? null) !== (saved[field] ?? null);
  return {
    ...(differs("name") ? { name: next.name } : {}),
    ...(differs("email") ? { email: next.email ?? null } : {}),
    ...(differs("phone") ? { phone: next.phone ?? null } : {}),
  };
};

/** Where a step's entity record lives; reads always see the latest write. */
export type StepStore<TSaved, TBody> = {
  readonly get: () => EntityStep<TSaved, TBody>;
  readonly set: (next: EntityStep<TSaved, TBody>) => void;
};

export type StepPlan<TSaved, TBody, TUpdate extends object> = {
  /** What the person checks before starting anew when an old create is unanswered. */
  readonly target: StaleTarget;
  /** Blank required field: nothing new is created and nothing is changed. */
  readonly isSkipped: boolean;
  readonly body: () => TBody;
  readonly update: (saved: TSaved, retryFields?: readonly string[]) => TUpdate;
  readonly uncertain?: (error: unknown) => boolean;
  readonly sendCreate: (pending: PendingCreate<TBody>) => Promise<TSaved>;
  readonly sendUpdate: (id: string, update: TUpdate) => Promise<TSaved>;
};

const settleCreate = async <TSaved extends { id: string }, TBody>(
  store: StepStore<TSaved, TBody>,
  pending: PendingCreate<TBody>,
  sendCreate: (pending: PendingCreate<TBody>) => Promise<TSaved>,
  uncertain = isUnconfirmedFailure,
): Promise<void> => {
  store.set({ ...store.get(), pending, status: "saving" });
  try {
    const saved = await sendCreate(pending);
    store.set({ id: saved.id, saved, status: "saved" });
  } catch (error) {
    // Unknown outcome: keep the exact request so a retry replays it. A refused
    // create saved nothing, so the next attempt sends the current form instead.
    store.set(
      uncertain(error)
        ? { ...store.get(), pending, status: "ambiguous" }
        : { ...store.get(), pending: undefined, status: "error" },
    );
    throw error;
  }
};

/**
 * Saves one entity step at most once: an unsettled create is repeated with its
 * own key and body, an existing entity is only PATCHed with what changed, and an
 * unchanged revisit sends nothing. Throws the failure; the store keeps what is known.
 */
export const saveEntityStep = async <
  TSaved extends { id: string },
  TBody,
  TUpdate extends object,
>(
  store: StepStore<TSaved, TBody>,
  plan: StepPlan<TSaved, TBody, TUpdate>,
): Promise<void> => {
  const step = store.get();
  if (step.pending) {
    // The server may have forgotten the key: a replay could create a second record.
    if (isStaleAttempt(step.pending)) throw new StaleCreate(plan.target);
    await settleCreate(store, step.pending, plan.sendCreate, plan.uncertain);
  } else if (!step.id) {
    if (plan.isSkipped) return;
    const pending = newPending(plan.body());
    await settleCreate(store, pending, plan.sendCreate, plan.uncertain);
  }

  const current = store.get();
  if (!current.id || !current.saved || plan.isSkipped) return;
  const update = plan.update(current.saved, current.retryFields);
  if (!hasChanges(update)) return;
  // Persist before sending so a reload mid-request also reasserts the user's
  // current values, including fields reverted to their pre-PATCH values.
  const retryFields = Object.keys(update);
  store.set({ ...current, retryFields, status: "saving" });
  try {
    const saved = await plan.sendUpdate(current.id, update);
    store.set({ id: current.id, saved, status: "saved" });
  } catch (error) {
    // A stock conflict may already have replaced the baseline with a fresh GET.
    if (store.get().saved !== current.saved) throw error;
    const uncertain = isUncertainWrite(error);
    // A refused retry does not resolve an earlier unanswered write.
    store.set({
      ...store.get(),
      retryFields: uncertain ? retryFields : current.retryFields,
      status: uncertain ? "ambiguous" : "error",
    });
    throw error;
  }
};
