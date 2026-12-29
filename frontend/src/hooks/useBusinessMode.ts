import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import axios, { type AxiosAdapter } from "axios";
import { useEffect, useSyncExternalStore } from "react";
import { api } from "../lib/api";
import { ACCESS_TOKEN_KEY } from "../lib/auth-session";
import { ORDER_DEPENDENT_QUERY_ROOTS } from "../lib/order-queries";
import { useAuth } from "./useAuth";
import { useOnReturnToTab } from "./useOnReturnToTab";

type Mode = "goods" | "service";
type Status = { completed?: boolean; businessMode?: Mode };

// Only the server authenticates the token. The subject detects a stale profile.
function subject(token: string | null): string | undefined {
  try {
    const payload = token?.split(".")[1];
    if (!payload) return;
    const { sub } = JSON.parse(
      atob(payload.replace(/-/g, "+").replace(/_/g, "/")),
    );
    return typeof sub === "string" && sub ? sub : undefined;
  } catch {
    return undefined;
  }
}

const storedToken = () => localStorage.getItem(ACCESS_TOKEN_KEY);

function subscribe(listener: () => void) {
  window.addEventListener("storage", listener);
  // Same-tab storage writes do not fire a storage event.
  const timer = window.setInterval(listener, 500);
  return () => {
    window.removeEventListener("storage", listener);
    window.clearInterval(timer);
  };
}

// AuthContext adopts a rotated token but retains the loaded profile. A new
// subject needs a fresh profile and a fresh QueryClient before mounting pages.
export function useProfileMatchesSession() {
  const { user } = useAuth();
  const token = useSyncExternalStore(subscribe, storedToken);
  const id = subject(token);
  const mismatch = !!user && !!id && user.id !== id;
  useEffect(() => {
    const key = "business-mode-profile-reload";
    if (!mismatch) {
      sessionStorage.removeItem(key);
      return;
    }
    if (subject(storedToken()) !== id || sessionStorage.getItem(key) === id)
      return;
    sessionStorage.setItem(key, id);
    window.location.reload();
  }, [id, mismatch]);
  return !!user && !!token && !mismatch;
}

const statusKey = (id?: string) => ["onboarding-status", id] as const;

type Account = { id?: string; token: string | null };

function checkAccount(expected: Account) {
  const stored = storedToken();
  const id = subject(stored);
  if (
    !expected.id ||
    !stored ||
    (id ? id !== expected.id : stored !== expected.token)
  )
    throw new Error("Account changed");
  return stored;
}

// Run after the shared authorization interceptor, including on 401 retries.
function accountAdapter(expected: Account): AxiosAdapter {
  return async (config) => {
    const stored = checkAccount(expected);
    if (config.headers.Authorization !== "Bearer " + stored)
      throw new Error("Account changed");
    return axios.getAdapter(api.defaults.adapter!)(config);
  };
}

function invalidateModeQueries(client: QueryClient) {
  for (const root of [
    ...ORDER_DEPENDENT_QUERY_ROOTS,
    ["products"],
    ["recipients"],
    ["receipts", "dashboard"],
  ]) {
    void client.invalidateQueries({ queryKey: root, refetchType: "none" });
  }
}

const MODE_CHANGED = "business-mode-changed";
let remoteChanges = 0;

export function announceModeChange(userId: string) {
  try {
    localStorage.setItem(MODE_CHANGED, userId);
    localStorage.removeItem(MODE_CHANGED);
  } catch {
    // A blocked notification must not turn a successful save into a failure.
  }
}

// Mount once in the shared sidebar, regardless of how many forms read the mode.
export function useModeSync() {
  const { user } = useAuth();
  const client = useQueryClient();
  useOnReturnToTab(!!user, () => {
    void client.refetchQueries(
      { queryKey: statusKey(user?.id), type: "active" },
      { cancelRefetch: false },
    );
  });

  useEffect(() => {
    function changed(event: StorageEvent) {
      if (!user || event.storageArea !== localStorage) return;
      // A quick logout/login may already have restored the same subject.
      const restored =
        (event.key === ACCESS_TOKEN_KEY || event.key === null) &&
        !event.newValue &&
        subject(storedToken()) === user.id;
      if (
        !restored &&
        (event.key !== MODE_CHANGED || event.newValue !== user.id)
      )
        return;
      remoteChanges++;
      const queryKey = statusKey(user.id);
      // Even an initial GET with no cached data may predate the other save.
      void client.cancelQueries({ queryKey });
      void client.invalidateQueries({ queryKey });
    }
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [client, user]);
}

export function useOnboardingStatus(revalidateOnEntry = false) {
  const { user, token } = useAuth();
  const current = { id: user?.id, token };
  const client = useQueryClient();
  const status = useQuery<Status>({
    queryKey: statusKey(user?.id),
    enabled: !!user,
    retry: false,
    retryOnMount: false,
    // Public routes unmount the storage listener. Recheck on shell and
    // dashboard entry, keeping the cached mode visible during the request.
    refetchOnMount: revalidateOnEntry ? "always" : true,
    networkMode: "always",
    queryFn: async ({ signal }) => {
      const { data } = await api.get<Status | { data: Status }>(
        "/settings/onboarding-status",
        { signal, adapter: accountAdapter(current) },
      );
      checkAccount(current);
      const next = "data" in data ? data.data : data;
      const previous = client.getQueryData<Status>(statusKey(user?.id));
      if (
        !signal.aborted &&
        (previous?.businessMode ?? "goods") !== (next.businessMode ?? "goods")
      )
        invalidateModeQueries(client);
      return next;
    },
  });
  // Keep the last known preference on refetch errors. Older servers and a
  // failed first read both retain the original shop experience.
  const mode = status.isPending
    ? undefined
    : (status.data?.businessMode ?? "goods");
  return {
    mode,
    completed: status.data?.completed,
    // The raw answer and error flag, for readers that must not default to goods.
    status: status.data,
    isError: status.isError,
    isFetching: status.isFetching,
    refetch: status.refetch,
  };
}

export function useBusinessMode(): {
  mode: Mode | undefined;
  isLoading: boolean;
  setMode(m: Mode): Promise<void>;
} {
  const { user, token } = useAuth();
  const { mode } = useOnboardingStatus();
  const current = { id: user?.id, token };
  const client = useQueryClient();
  const queryKey = statusKey(user?.id);
  const { mutateAsync } = useMutation({
    // Serialize writes across all consumers for this account, including remounts.
    mutationKey: ["business-mode", user?.id],
    scope: { id: "business-mode:" + user?.id },
    networkMode: "always",
    mutationFn: async (businessMode: Mode) => {
      if (!user) throw new Error("Inactive account");
      checkAccount(current);
      const status = client.getQueryCache().find({ queryKey });
      if (!status?.isActive()) throw new Error("Inactive account");
      const beforeSave = remoteChanges;
      const { data } = await api.put<{ businessMode: Mode }>(
        "/settings/business-mode",
        { businessMode },
        { adapter: accountAdapter(current) },
      );
      if (data.businessMode !== businessMode)
        throw new Error("Unexpected mode");
      announceModeChange(user.id);
      checkAccount(current);
      if (client.getQueryCache().find({ queryKey }) !== status) return;
      // A GET started before or during this PUT must not restore the old choice.
      await client.cancelQueries({ queryKey });
      checkAccount(current);
      // A concurrent tab may have committed after us but answered first.
      if (beforeSave !== remoteChanges) {
        await client.invalidateQueries({ queryKey });
        return;
      }
      const needsCompletion =
        typeof client.getQueryData<Status>(queryKey)?.completed !== "boolean";
      client.setQueryData<Status>(queryKey, (previous) => ({
        ...previous,
        businessMode,
      }));
      // A successful switch after a failed first read still needs the wizard flag.
      if (needsCompletion) {
        void client.invalidateQueries({ queryKey });
      }
      invalidateModeQueries(client);
    },
  });
  return { mode, isLoading: mode === undefined, setMode: mutateAsync };
}
