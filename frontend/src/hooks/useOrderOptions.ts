import { useEffect, useState } from "react";
import { useInfiniteQuery, useQueries } from "@tanstack/react-query";
import {
  productsApi,
  recipientsApi,
  type PaginatedResponse,
  type PaginationParams,
} from "../lib/api";
import { useCatalogModeState } from "../components/products/useCatalogMode";

const PAGE_SIZE = 25;

/** List pages and selected records use distinct cache keys; table caches stay untouched. */
function useEntityOptions<T extends { id: string }>(
  entity: string,
  api: {
    getAll: (
      params?: PaginationParams,
    ) => Promise<{ data: PaginatedResponse<T> }>;
    getById: (id: string) => Promise<{ data: T }>;
  },
  selectedIds: string[],
  kind?: "goods" | "service",
) {
  const waitingForMode = entity === "products" && !kind;
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const list = useInfiniteQuery({
    queryKey: [entity, "order-options", kind, debouncedSearch],
    enabled: !waitingForMode,
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      api.getAll({
        ...(kind && { kind }),
        limit: PAGE_SIZE,
        offset: pageParam,
        search: debouncedSearch || undefined,
      }),
    getNextPageParam: (lastPage, pages) => {
      const loaded = pages.reduce(
        (count, page) => count + page.data.data.length,
        0,
      );
      return lastPage.data.data.length > 0 && loaded < lastPage.data.total
        ? loaded
        : undefined;
    },
  });
  const pageItems = list.data?.pages.flatMap((page) => page.data.data) ?? [];
  const selected = useQueries({
    queries: [...new Set(selectedIds.filter(Boolean))].map((id) => ({
      // Hydrate saved lines by ID even when their kind differs from the list.
      queryKey: [entity, "order-option", id],
      queryFn: () => api.getById(id),
      // A visible page already carries the complete record.
      initialData: () => {
        const item = pageItems.find((option) => option.id === id);
        return item ? { data: item } : undefined;
      },
    })),
  });
  const selectedItems = selected.flatMap((result) =>
    result.data ? [result.data.data] : [],
  );
  const records = [
    ...new Map(
      [...pageItems, ...selectedItems].map((item) => [item.id, item]),
    ).values(),
  ];
  const isSearching =
    waitingForMode || search.trim() !== debouncedSearch || list.isFetching;
  return {
    records,
    options: isSearching ? [] : pageItems,
    search,
    setSearch,
    isSearching,
    hasNextPage: list.hasNextPage,
    loadMore: () => {
      if (!isSearching) void list.fetchNextPage();
    },
    error: list.error ?? selected.find((result) => result.error)?.error,
    isHydrating: waitingForMode || selected.some((result) => result.isPending),
  };
}

// The forms' own mode: unknown while the first status read is pending or failed,
// so a service account never sees goods listed as a fallback. A failed read is
// surfaced (`modeFailed` + `retryMode`) so the forms never wait on it forever;
// once Retry resolves the mode the list loads with `?kind=<mode>`.
export const useOrderProducts = (selectedIds: string[] = []) => {
  const { mode, failed, retrying, retry } = useCatalogModeState();
  return {
    ...useEntityOptions("products", productsApi, selectedIds, mode),
    mode,
    modeFailed: failed,
    modeRetrying: retrying,
    retryMode: retry,
  };
};
export const useOrderRecipients = (selectedIds: string[] = []) =>
  useEntityOptions("recipients", recipientsApi, selectedIds);
