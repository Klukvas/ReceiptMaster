import { api } from "../../lib/api";
import type { ItemKind } from "../products/item-kind";

export function readSession<T>(key: string | null): T | undefined {
  try {
    return key
      ? (JSON.parse(sessionStorage.getItem(key) ?? "null") ?? undefined)
      : undefined;
  } catch {
    return undefined;
  }
}

export function saveSession(key: string | null, value: unknown) {
  if (!key) return;
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The component still owns the in-memory attempt when storage is disabled.
  }
}

export const completeSetup = (businessMode: ItemKind) =>
  api.post("/settings/onboarding-complete", { businessMode });
