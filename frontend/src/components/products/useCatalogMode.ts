import { useQuery } from "@tanstack/react-query";
import { settingsApi } from "../../lib/api";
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
 * The account's mode from the shared onboarding-status query. It stays undefined while the
 * first load is pending or failed: callers must not guess goods for a service account.
 */
export function useCatalogModeState() {
  const query = useQuery({
    queryKey: ["onboarding-status"],
    queryFn: settingsApi.getOnboardingStatus,
    staleTime: 60_000,
  });
  const mode = modeFromStatus(query.data?.data as StatusPayload);
  return {
    mode,
    failed: !mode && query.isError,
    retry: () => void query.refetch(),
  };
}

export function useCatalogMode(): ItemKind | undefined {
  return useCatalogModeState().mode;
}
