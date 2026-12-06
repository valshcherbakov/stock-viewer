import { useEffect, useState } from 'react';

const RETRY_MS = 30_000;

/**
 * Runs `load` when `key` changes and again every `refreshMs` (if given).
 * Keeps the last good data while a refresh is in flight, and retries a
 * failed load after RETRY_MS (e.g. when the server hit an API rate limit).
 * With `keepPrevious: false`, data from the previous key is cleared when the
 * key changes, so a new chart range never shows the old range's data.
 */
export function useFetch(key, load, refreshMs, { keepPrevious = true } = {}) {
  const [state, setState] = useState({ data: null, error: null, loading: Boolean(key) });

  useEffect(() => {
    if (!key) {
      setState({ data: null, error: null, loading: false });
      return undefined;
    }
    let alive = true;
    let retry = null;
    setState((s) => (keepPrevious ? { ...s, loading: true } : { data: null, error: null, loading: true }));
    const run = () => {
      clearTimeout(retry);
      return load()
        .then((data) => alive && setState({ data, error: null, loading: false }))
        .catch((err) => {
          if (!alive) return;
          setState((s) => ({ ...s, error: err.message, loading: false }));
          retry = setTimeout(run, RETRY_MS);
        });
    };
    run();
    const id = refreshMs ? setInterval(run, refreshMs) : null;
    return () => {
      alive = false;
      clearTimeout(retry);
      if (id) clearInterval(id);
    };
    // `load` is rebuilt each render; `key` captures everything it depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refreshMs]);

  return { ...state, retryInSec: RETRY_MS / 1000 };
}
