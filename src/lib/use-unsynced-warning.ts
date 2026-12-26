import { useCallback, useSyncExternalStore } from "react";

export function useUnsyncedWarning(since: string | null | undefined) {
  const deadline = since ? Date.parse(since) + 86_400_000 : Infinity;
  const subscribe = useCallback(
    (notify: () => void) => {
      const delay = deadline - Date.now();
      if (!Number.isFinite(delay) || delay <= 0) return () => {};
      const timer = window.setTimeout(notify, delay);
      return () => window.clearTimeout(timer);
    },
    [deadline],
  );
  return useSyncExternalStore(subscribe, () => Date.now() >= deadline);
}
