"use client";

import { useCallback, useState } from "react";

/** Runs an async action while blocking double submits and capturing any thrown error message. */
export function useAsyncAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clearError = useCallback(() => setError(null), []);
  const run = useCallback(async (act: () => unknown) => {
    setError(null);
    setBusy(true);
    try {
      await act();
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, clearError, run };
}
