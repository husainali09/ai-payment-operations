import { useCallback, useEffect, useState } from "react";

// Loads data with `loader` when the component mounts or `deps` change.
// Returns { data, error, loading, reload }.
export const useApi = (loader, deps = []) => {
  const [state, setState] = useState({ data: null, error: null, loading: true });

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(loader, deps);

  const run = useCallback(() => {
    let cancelled = false;
    setState((s) => ({ ...s, loading: true, error: null }));
    load()
      .then((data) => !cancelled && setState({ data, error: null, loading: false }))
      .catch((error) => !cancelled && setState({ data: null, error, loading: false }));
    return () => {
      cancelled = true;
    };
  }, [load]);

  useEffect(run, [run]);

  return { ...state, reload: run };
};
