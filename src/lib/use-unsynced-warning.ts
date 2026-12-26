import { useEffect, useState } from "preact/hooks";

export function useUnsyncedWarning(since: string | null | undefined) {
  const deadline = since ? Date.parse(since) + 86_400_000 : Infinity;
  const [now, setNow] = useState(Date.now);
  const overdue = now >= deadline;
  useEffect(() => {
    if (overdue || !Number.isFinite(deadline)) return;
    const timer = window.setTimeout(() => setNow(Date.now()), deadline - Date.now());
    return () => window.clearTimeout(timer);
  }, [deadline, now, overdue]);
  return overdue;
}
