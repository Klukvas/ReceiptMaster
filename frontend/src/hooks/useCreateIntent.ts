import { useEffect, useLayoutEffect, useRef } from "react";
import { useSearchParams } from "react-router-dom";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CreateIntent {
  /** Record to preselect in the create form (e.g. the recipient the user came from). */
  recipientId?: string;
}

/** Consume a URL intent once, even when effects replay before the URL is replaced. */
function useUrlIntent(
  key: string,
  ready: boolean,
  consume: (value: string, remaining: URLSearchParams) => boolean,
) {
  const [params, setParams] = useSearchParams();
  const handler = useRef(consume);
  const handled = useRef<string | null>(null);
  useLayoutEffect(() => {
    handler.current = consume;
  }, [consume]);

  useEffect(() => {
    const value = params.get(key);
    if (value === null) {
      handled.current = null;
      return;
    }
    const search = params.toString();
    if (!ready || handled.current === search) return;
    const remaining = new URLSearchParams(params);
    remaining.delete(key);
    if (handler.current(value, remaining)) {
      handled.current = search;
      // Delete from the latest URL, not this snapshot: two intents consumed in the same
      // render would otherwise write each other's key back.
      const consumed = [...new Set(params.keys())].filter(
        (name) => !remaining.has(name),
      );
      setParams(
        (latest) => {
          const next = new URLSearchParams(latest);
          consumed.forEach((name) => next.delete(name));
          return next;
        },
        { replace: true },
      );
    }
  }, [key, params, ready, setParams]);
}

/**
 * Opens a page's create form when it is reached through `?create=1` (dashboard quick
 * actions, "Create order" in a recipient's drawer), then removes the parameter so a
 * refresh does not reopen it. The id comes from the URL, so only UUIDs are passed on.
 */
export function useCreateIntent(
  onCreate: (intent: CreateIntent) => void,
  /** Hold the intent until what the handler needs (e.g. plan limits) has loaded. */
  ready = true,
): void {
  useUrlIntent("create", ready, (value, remaining) => {
    if (value !== "1") return false;
    const id = remaining.get("recipientId");
    remaining.delete("recipientId");
    onCreate({ recipientId: id && UUID_PATTERN.test(id) ? id : undefined });
    return true;
  });
}

export function useViewIntent(onView: (id: string) => void) {
  useUrlIntent("view", true, (id) => {
    if (UUID_PATTERN.test(id)) onView(id);
    return true;
  });
}
