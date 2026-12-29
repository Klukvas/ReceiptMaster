import { useOnboardingStatus } from "../../hooks/useBusinessMode";
import type { ItemKind } from "./item-kind";

type StatusPayload = { businessMode?: ItemKind } | { data?: unknown } | undefined;

/** A successful status without businessMode is a goods account. No status is no answer. */
export function modeFromStatus(payload: StatusPayload): ItemKind | undefined {
  if (!payload) return undefined;
  const status = "data" in payload ? payload.data : payload;
  if (!status || typeof status !== "object") return undefined;
  return (status as { businessMode?: ItemKind }).businessMode === "service"
    ? "service"
    : "goods";
}

/**
 * The account's mode from the shared onboarding-status query (`useOnboardingStatus`, so a
 * switch in Settings reaches every reader at once). It stays undefined while the first load
 * is pending or failed: callers must not guess goods for a service account.
 */
export function useCatalogModeState() {
  const { status, isError, isFetching, refetch } = useOnboardingStatus();
  const mode = modeFromStatus(status);
  return {
    mode,
    failed: !mode && isError,
    retrying: isFetching,
    retry: () => void refetch(),
  };
}

export function useCatalogMode(): ItemKind | undefined {
  return useCatalogModeState().mode;
}
