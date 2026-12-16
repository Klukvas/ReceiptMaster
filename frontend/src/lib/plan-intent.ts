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
    store(storage).setItem(
      PLAN_INTENT_KEY,
      JSON.stringify({ plan, at: now }),
    );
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
