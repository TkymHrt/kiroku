import { useEffect, useState } from "preact/hooks";

export function useUnsyncedWarning(since: string | null | undefined) {
  const deadline = since ? Date.parse(since) + 86_400_000 : Infinity;
  const [, refresh] = useState(0);
  // Suspended tabs can resume after the deadline but before their timer runs.
  // oxlint-disable-next-line react/purity -- Read wall time on every render as well as on wake.
  const overdue = Date.now() >= deadline;
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    let timer: number | undefined;
    function check() {
      window.clearTimeout(timer);
      const remaining = deadline - Date.now();
      if (remaining <= 0 !== overdue) refresh((tick) => tick + 1);
      else if (remaining > 0) timer = window.setTimeout(check, Math.min(remaining, 2_147_483_647));
    }
    check();
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [deadline, overdue]);
  return overdue;
}
