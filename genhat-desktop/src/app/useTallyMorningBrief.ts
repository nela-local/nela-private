import { useEffect } from "react";
import { refreshTallyBooks } from "./tallyBooksRead";
import { useTallyStore } from "../stores/tallyStore";

/** While NELA is open on this PC, build today's brief after the chosen time. */
export function useTallyMorningBrief(): void {
  const connected = useTallyStore((s) => s.connected);
  const company = useTallyStore((s) => s.company);

  useEffect(() => {
    if (!connected || !company.trim()) return;
    const tick = () => {
      void refreshTallyBooks("brief");
    };
    tick();
    const timer = window.setInterval(tick, 60_000);
    return () => window.clearInterval(timer);
  }, [connected, company]);
}
