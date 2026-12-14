"use client";

import type { QueryState } from "@tanstack/react-query";
import { startTransition, useEffect, useState } from "react";
import type { RouterOutputs } from "~/trpc/react";

type BlockingState = QueryState<
  RouterOutputs["servers"]["blockingStatus"],
  unknown
>;

export function createBlockingInterval() {
  let zeroSince = new Map<string, number>();
  return ({ state }: { state: BlockingState }) => {
    let seconds = 30;
    if (state.status !== "success") {
      zeroSince.clear();
      return seconds * 1000;
    }
    const currentZeros = new Map<string, number>();
    for (const result of state.data ?? []) {
      if (!result.success || result.data.enabled) {
        continue;
      }
      const { serverId, data } = result;
      if (data.autoEnableInSec) {
        seconds = Math.min(seconds, data.autoEnableInSec);
        continue;
      }
      // Blocky omits the remaining time during both the last partial second and an indefinite pause.
      const since = zeroSince.get(serverId) ?? state.dataUpdatedAt;
      currentZeros.set(serverId, since);
      if (state.dataUpdatedAt - since < 1000) {
        seconds = 1;
      }
    }
    zeroSince = currentZeros;
    return Math.max(1000, state.dataUpdatedAt + seconds * 1000 - Date.now());
  };
}

export function useCountdown(seconds: number | undefined, updatedAt: number) {
  const [remaining, setRemaining] = useState<number | null>(null);
  useEffect(() => {
    if (!seconds) {
      startTransition(() => setRemaining(null));
      return;
    }
    const deadline = updatedAt + seconds * 1000;
    function tick() {
      setRemaining(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    }
    startTransition(tick);
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [seconds, updatedAt]);
  return remaining;
}
