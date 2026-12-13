import {
  differs,
  oracleProperty,
  pass,
  useOracleClock,
  violation,
} from "@tanstack/oracles";
import {
  environmentManager,
  QueryClient,
  QueryObserver,
} from "@tanstack/react-query";
import fc from "fast-check";
import { vi } from "vitest";
import type { RouterOutputs } from "~/trpc/react";
import { createBlockingInterval } from "./use-countdown";

const expiry = fc.integer({ min: 1, max: 62_000 });
const pauseTimes = fc.array(
  fc.oneof(expiry, fc.constant(0), fc.constant(null)),
  {
    minLength: 1,
    maxLength: 4,
  },
);
const duration = 65_000;
const steps = Array.from(
  { length: duration / 1000 },
  (_, second) => (second + 1) * 1000,
);
const regression =
  "primary omits the remaining time before a three-second pause ends";

oracleProperty({
  id: "blocking-expiry",
  owns: ["src/hooks/use-countdown.ts#createBlockingInterval"],
  law: {
    statement:
      "By the first whole second at or after each pause ends, the dashboard sees the server enabled. Only a countdown and a single confirmation of a disabled server with no remaining time can require extra reads. Failed requests resume normal polling.",
    authority:
      "Blocky's whole-second autoEnableInSec and the dashboard's 30-second status refresh. The shortened pause reproduced a disabled server with no remaining time during the final second.",
    limits:
      "A focused dashboard with instantaneous reads and query retries disabled. Zero means initially enabled and null means permanently disabled.",
  },
  histories: {
    arbitrary: fc.record({
      pauses: pauseTimes,
      recover: fc.boolean(),
      omitZero: fc.boolean(),
    }),
    runs: 15,
    fixedSeeds: [1],
    bases: 2,
    states: ["staggered", "permanent", "recovery"],
    fixed: [
      {
        name: "a short pause arrives after a failed expiry confirmation",
        history: { pauses: [1, 0], recover: true, omitZero: false },
        enters: ["recovery"],
      },
      {
        name: regression,
        history: { pauses: [2950, 0], recover: false, omitZero: true },
        enters: [],
      },
    ],
    constructed: [
      {
        name: "two timers cross the poll boundary",
        enters: ["staggered", "recovery"],
        build: (history) => ({
          pauses: [30_010, 31_100, ...history.pauses.slice(0, 2)],
          recover: true,
          omitZero: history.omitZero,
        }),
      },
      {
        name: "permanent disable",
        enters: ["permanent"],
        build: () => ({ pauses: [null], recover: false, omitZero: true }),
      },
    ],
  },
  reached: ({ pauses, recover }) => [
    ...(recover ? ["recovery"] : []),
    ...(pauses.includes(null) ? ["permanent"] : []),
    ...(new Set(pauses.filter((at) => at && at > 0)).size > 1
      ? ["staggered"]
      : []),
  ],
  model: ({ pauses, recover }) => [
    ...(recover
      ? [
          ["error", 2],
          ["success", 3],
        ]
      : []),
    ...steps.map((ms) => pauses.map((at) => at !== null && ms >= at)),
  ],
  driver: async ({ pauses, recover, omitZero }, observe) => {
    const clock = useOracleClock();
    const server = environmentManager.isServer();
    environmentManager.setIsServer(() => false);
    const client = new QueryClient();
    let start = Date.now();
    let offline = false;
    let activePauses = recover ? pauses.map(() => null) : pauses;
    let reads = 0;
    const observer = new QueryObserver(client, {
      queryKey: ["blocking"],
      retry: false,
      refetchInterval: createBlockingInterval(),
      queryFn: (): RouterOutputs["servers"]["blockingStatus"] => {
        reads += 1;
        if (offline) {
          throw new Error("Status unavailable at the end of the first pause");
        }
        const elapsed = Date.now() - start;
        return activePauses.map((at, index) => {
          const left =
            at === null ? Number.POSITIVE_INFINITY : Math.max(0, at - elapsed);
          const seconds = at === null ? 0 : Math.floor(left / 1000);
          return {
            serverId: String(index),
            success: true,
            data: {
              enabled: left === 0,
              ...(omitZero && seconds === 0
                ? {}
                : { autoEnableInSec: seconds }),
            },
          };
        });
      },
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      if (recover) {
        offline = true;
        await vi.advanceTimersByTimeAsync(30_999);
        observe("waiting after error", [
          observer.getCurrentResult().status,
          reads,
        ]);
        offline = false;
        start = Date.now() + 1;
        activePauses = pauses;
        await vi.advanceTimersByTimeAsync(1);
        observe("recovered", [observer.getCurrentResult().status, reads]);
      }
      for (const ms of steps) {
        setTimeout(
          () =>
            observe(
              String(ms),
              observer
                .getCurrentResult()
                .data?.map((row) => row.success && row.data.enabled),
            ),
          ms + 1,
        );
      }
      await vi.advanceTimersByTimeAsync(duration + 1);
      observe("reads", reads);
    } finally {
      unsubscribe();
      client.clear();
      environmentManager.setIsServer(() => server);
      clock.release();
    }
  },
  check: ({ pauses, recover }, trace, expected) => {
    for (const [index, enabled] of expected.entries()) {
      const mismatch = differs(
        trace[index]?.checkpoint ?? String(index),
        "fresh status",
        trace[index]?.value,
        enabled,
      );
      if (mismatch) {
        return mismatch;
      }
    }
    const reads = trace.at(-1)?.value;
    const timers = new Set(pauses.filter((at) => at && at > 0));
    const minReads = 1 + Math.floor(duration / 30_000) + (recover ? 2 : 0);
    const maxReads = minReads + timers.size * 2 + Number(pauses.includes(null));
    if (typeof reads !== "number" || reads < minReads || reads > maxReads) {
      return violation(
        "reads",
        `expected ${minReads} to ${maxReads} reads, got ${reads}`,
        "polling",
      );
    }
    return pass;
  },
  calibrations: [
    {
      name: "missed expiry",
      law: "fresh status",
      history: { fixed: regression },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "3000" ? { ...item, value: [false, true] } : item,
        ),
    },
    {
      name: "permanent disable polled every second",
      law: "polling",
      history: { constructed: "permanent disable" },
      corrupt: (trace) => [
        ...trace.slice(0, -1),
        { checkpoint: "reads", value: 66 },
      ],
    },
  ],
});
