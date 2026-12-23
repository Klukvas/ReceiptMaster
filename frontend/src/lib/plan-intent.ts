import { isPaidPlan, type PaidPlan } from "./plan-catalog";

const PLAN_INTENT_KEY = "rm.planIntent";
// Forget abandoned choices so returning visitors do not see a stale offer.
const PLAN_INTENT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const store = (storage?: Store): Store => storage ?? window.localStorage;

export function clearPlanIntent(storage?: Store) {
  try {
    store(storage).removeItem(PLAN_INTENT_KEY);
  } catch {
    /* Storage is optional. */
  }
}

export function savePlanIntent(
  plan: PaidPlan,
  now = Date.now(),
  storage?: Store,
) {
  try {
    store(storage).setItem(PLAN_INTENT_KEY, JSON.stringify({ plan, at: now }));
  } catch {
    /* Storage is optional. */
  }
}

export function readPlanIntent(
  now = Date.now(),
  storage?: Store,
): PaidPlan | null {
  try {
    const raw = store(storage).getItem(PLAN_INTENT_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (
      isPaidPlan(value?.plan) &&
      Number.isFinite(value.at) &&
      value.at <= now &&
      now - value.at < PLAN_INTENT_TTL_MS
    )
      return value.plan;
  } catch {
    /* Invalid or unavailable storage. */
  }
  clearPlanIntent(storage);
  return null;
}

const PROMO_CODE_KEY = "rm.promoCode";
// A shared promo link stays good for a week of browsing before the visitor checks out.
const PROMO_CODE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** The backend's checkout `discountCode` rule; anything else would be refused with a 400. */
export const PROMO_CODE_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
export const PROMO_QUERY_PARAM = "promo";

export const isPromoCode = (value: unknown): value is string =>
  typeof value === "string" && PROMO_CODE_PATTERN.test(value);

export function clearPromoCode(storage?: Store) {
  try {
    store(storage).removeItem(PROMO_CODE_KEY);
  } catch {
    /* Storage is optional. */
  }
}

/** Keeps a valid code from a link; a malformed one is ignored and leaves the stored code alone. */
export function savePromoCode(code: string, now = Date.now(), storage?: Store) {
  if (!isPromoCode(code)) return;
  try {
    store(storage).setItem(PROMO_CODE_KEY, JSON.stringify({ code, at: now }));
  } catch {
    /* Storage is optional. */
  }
}

export function readPromoCode(
  now = Date.now(),
  storage?: Store,
): string | null {
  try {
    const raw = store(storage).getItem(PROMO_CODE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (
      isPromoCode(value?.code) &&
      Number.isFinite(value.at) &&
      value.at <= now &&
      now - value.at < PROMO_CODE_TTL_MS
    )
      return value.code;
  } catch {
    /* Invalid or unavailable storage. */
  }
  clearPromoCode(storage);
  return null;
}

/** `?promo=CODE` on any page the visitor opens. */
export function savePromoCodeFromSearch(search: string, now = Date.now()) {
  const code = new URLSearchParams(search).get(PROMO_QUERY_PARAM);
  if (code !== null) savePromoCode(code.trim(), now);
}
