import { useCallback, useEffect, useState } from "react";
import type { TripoBalance } from "@shared/tripo.ts";

export type TripoBalanceState =
  | { status: "loading" }
  | { status: "ready"; balance: TripoBalance }
  | { status: "unavailable"; error?: string };

/** Tripo's balance, read when shown; reading it is free. Off when `enabled` is false. */
export function useTripoBalance(enabled = true): [TripoBalanceState, () => void] {
  const [state, setState] = useState<TripoBalanceState>({ status: "loading" });
  const [reads, setReads] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    setState({ status: "loading" });
    window.catkit
      .tripoBalance()
      .then((balance) => {
        if (current) setState(balance ? { status: "ready", balance } : { status: "unavailable" });
      })
      .catch((cause: unknown) => {
        if (current)
          setState({
            status: "unavailable",
            error: cause instanceof Error ? cause.message : String(cause),
          });
      });
    return () => {
      current = false;
    };
  }, [enabled, reads]);
  return [state, useCallback(() => setReads((count) => count + 1), [])];
}
