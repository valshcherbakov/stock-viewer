import { useEffect, useState } from 'react';

/**
 * Runs `load` when `key` changes and again every `refreshMs` (if given).
 * Keeps the last good data while a refresh is in flight.
 */
export function useFetch(key, load, refreshMs) {
  const [state, setState] = useState({ data: null, error: null, loading: Boolean(key) });

  useEffect(() => {
    if (!key) {
      setState({ data: null, error: null, loading: false });
      return undefined;
    }
    let alive = true;
    setState((s) => ({ ...s, loading: true }));
    const run = () =>
      load()
        .then((data) => alive && setState({ data, error: null, loading: false }))
        .catch((err) => alive && setState((s) => ({ ...s, error: err.message, loading: false })));
    run();
    const id = refreshMs ? setInterval(run, refreshMs) : null;
    return () => {
      alive = false;
      if (id) clearInterval(id);
    };
    // `load` is rebuilt each render; `key` captures everything it depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refreshMs]);

  return state;
}
