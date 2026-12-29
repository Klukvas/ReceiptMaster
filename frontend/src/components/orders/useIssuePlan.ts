import { skipToken, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { SUBSCRIPTION_STATUS_KEY } from "../../hooks/useSubscriptionRefresh";
import { httpStatusOf } from "../../lib/api-errors";
import {
  isDocumentTypeAllowed,
  subscriptionApi,
  type SubscriptionStatus,
} from "../../lib/subscriptionApi";

// A server refusal overrides the current snapshot until the next status refresh.
// Keep it across the repeat dialog → order handoff without changing billing data.
const ACT_REFUSAL = ["issue-act-refusal"] as const;

// Invoices and acts can also be retried on a repeated goods order.
export const needsIssuePlan = (service: boolean, type: string) =>
  service || type === "invoice" || type === "act";

function permitsType(status: SubscriptionStatus, type: string, refused: boolean) {
  return (
    (type !== "act" || (!refused && status.plan !== "free")) &&
    isDocumentTypeAllowed(status, type)
  );
}

function currentPlan(cache: QueryClient) {
  return cache.getQueryState<SubscriptionStatus>(SUBSCRIPTION_STATUS_KEY);
}

// A refetch retains the previous successful data. Wait through replacement
// fetches too, but let paused, failed or removed queries return to the retry UI.
function waitForRefresh(cache: QueryClient) {
  return new Promise<void>((resolve) => {
    const unsubscribe = cache.getQueryCache().subscribe(() => {
      if (currentPlan(cache)?.fetchStatus === "fetching") return;
      unsubscribe();
      resolve();
    });
  });
}

/**
 * A null type checks only that a plan is resolved (the repeat itself).
 * Undefined means the write was blocked. Preserve any order already created.
 */
export type RunWithPlan = <T>(
  type: string | null,
  send: (status: SubscriptionStatus) => Promise<T>,
) => Promise<T | undefined>;

export function useIssuePlan({ enabled = true, refresh = false } = {}) {
  const cache = useQueryClient();
  const { data: refusedAt } = useQuery<number>({ queryKey: ACT_REFUSAL, queryFn: skipToken });
  const { data: status, dataUpdatedAt, fetchStatus, isSuccess, refetch } = useQuery({
    queryKey: SUBSCRIPTION_STATUS_KEY,
    queryFn: subscriptionApi.getStatus,
    ...(refresh && { staleTime: 0 }),
    enabled,
  });
  const isLoading = fetchStatus === "fetching";
  const resolved = enabled && !!status && isSuccess && fetchStatus === "idle";
  // Guard the initial selection against a click before React renders a refresh.
  const isCurrent = () => {
    const latest = currentPlan(cache);
    return (
      resolved &&
      latest?.status === "success" &&
      latest.fetchStatus === "idle" &&
      latest.data === status &&
      cache.getQueryData(ACT_REFUSAL) === refusedAt
    );
  };
  const permits = (type: string) =>
    resolved && permitsType(status, type, refusedAt === dataUpdatedAt);

  // Never authorize an async continuation with the plan from its render.
  // Read the cache and start the request in the same synchronous turn.
  const runWithPlan: RunWithPlan = async (type, send) => {
    let latest = currentPlan(cache);
    while (latest?.fetchStatus === "fetching") {
      await waitForRefresh(cache);
      latest = currentPlan(cache);
    }
    if (!enabled || latest?.status !== "success" || latest.fetchStatus !== "idle" || !latest.data)
      return;
    const refused = cache.getQueryData(ACT_REFUSAL) === latest.dataUpdatedAt;
    if (type !== null && !permitsType(latest.data, type, refused)) return;
    try {
      return await send(latest.data);
    } catch (error) {
      if (type !== "act" || httpStatusOf(error) !== 402) throw error;
      cache.setQueryData(ACT_REFUSAL, currentPlan(cache)?.dataUpdatedAt);
      return;
    }
  };

  return {
    status,
    isLoading,
    resolved,
    isCurrent,
    runWithPlan,
    retry: () => void refetch(),
    permits,
    allowed: { invoice: permits("invoice"), act: permits("act") },
  };
}
