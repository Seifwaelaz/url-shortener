import { useCallback, useEffect, useState } from "react";
import { api, errorMessage, type Page } from "../../lib/api";

type State<T> = {
  url: string | null; // which query this data belongs to
  items: T[];
  cursor: number | null;
  error: string | null;
};

/**
 * Cursor ("load more") pagination over an endpoint returning { items, nextCursor }.
 * Data is tagged with the URL it was fetched for, so `loading` is derived (no
 * setState-in-effect) and a slow response for an old query can't overwrite a newer one.
 */
export function usePaged<T>(url: string) {
  const [state, setState] = useState<State<T>>({ url: null, items: [], cursor: null, error: null });
  const [loadingMore, setLoadingMore] = useState(false);

  const fetchPage = useCallback(
    (after: number | null) => {
      const sep = url.includes("?") ? "&" : "?";
      return api<Page<T>>(after ? `${url}${sep}cursor=${after}` : url);
    },
    [url],
  );

  useEffect(() => {
    let current = true;
    fetchPage(null)
      .then((p) => current && setState({ url, items: p.items, cursor: p.nextCursor, error: null }))
      .catch(
        (e: unknown) =>
          current && setState({ url, items: [], cursor: null, error: errorMessage(e) }),
      );
    return () => {
      current = false;
    };
  }, [url, fetchPage]);

  const loadMore = useCallback(() => {
    if (!state.cursor) return;
    setLoadingMore(true);
    fetchPage(state.cursor)
      .then((p) =>
        setState((s) =>
          s.url === url ? { ...s, items: [...s.items, ...p.items], cursor: p.nextCursor } : s,
        ),
      )
      .catch((e: unknown) => setState((s) => ({ ...s, error: errorMessage(e) })))
      .finally(() => setLoadingMore(false));
  }, [state.cursor, fetchPage, url]);

  const setItems = useCallback((update: (items: T[]) => T[]) => {
    setState((s) => ({ ...s, items: update(s.items) }));
  }, []);

  const fresh = state.url === url;
  return {
    items: fresh ? state.items : [],
    setItems,
    loading: !fresh || loadingMore,
    error: fresh ? state.error : null,
    hasMore: fresh && state.cursor !== null,
    loadMore,
  };
}
