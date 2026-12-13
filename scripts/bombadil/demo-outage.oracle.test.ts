import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { demoOutage } from "./demo-outage";

const query = "Query failedUnable to reach the Blocky API.Retry";
const command = "Unable to complete the actionUnable to reach the Blocky API.";
const logs = {
  status: "%c << query #11 %cservers.blockingStatus%c %O",
  command: "%c << mutation #14 %cservers.command%c %O",
  query: "%c << mutation #54 %cservers.query%c %O",
  unrelated: "%c << query #55 %cservers.statistics%c %O",
};
const messages = [query, command, "Query failedHTTP 500Retry"];
const lookup = { offline: true, method: "query" } as const;

oracleProperty({
  id: "demo-api-outage",
  owns: ["scripts/bombadil/demo-outage.ts#demoOutage"],
  law: {
    statement:
      "Only a deliberately disabled demo API explains a status failure. Its command and query failures also need the matching offline notice. Unrelated errors still fail.",
    authority:
      "The demo service switch and the visible failure messages for an offline lookup and cache flush.",
    limits: "One browser snapshot with error logs and visible notices.",
  },
  histories: {
    arbitrary: fc.record({
      offline: fc.boolean(),
      method: fc.constantFrom("status", "command", "query", "unrelated"),
      notices: fc.subarray(messages),
    }),
    fixedSeeds: [1],
    runs: 40,
    bases: 2,
    fixed: [
      {
        name: "offline query with Retry",
        history: { ...lookup, notices: [query] },
      },
      {
        name: "failed cache flush",
        history: { offline: true, method: "command", notices: [command] },
      },
      {
        name: "unexpected failure after recovery",
        history: { ...lookup, offline: false, notices: [query] },
      },
      {
        name: "another operation failed",
        history: { ...lookup, notices: [command] },
      },
    ],
    states: ["offline query"],
    constructed: [
      {
        name: "query during the outage",
        enters: ["offline query"],
        build: () => ({ ...lookup, notices: [query] }),
      },
    ],
  },
  reached: ({ offline, method, notices }) =>
    offline && method === "query" && notices.includes(query)
      ? ["offline query"]
      : [],
  model: ({ offline, method, notices }) => {
    const explained = new Set(["status"]);
    if (notices.includes(query)) {
      explained.add("query");
    }
    if (notices.includes(command)) {
      explained.add("command");
    }
    return offline && explained.has(method);
  },
  driver: ({ offline, method, notices }, observe) => {
    observe("expected", demoOutage(offline, notices, logs[method]));
  },
  check: (_, trace, expected) =>
    differs("expected", "demo-api-outage", trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "hide a failure after recovery",
      law: "demo-api-outage",
      history: { fixed: "unexpected failure after recovery" },
      corrupt: (trace) => trace.map((item) => ({ ...item, value: true })),
    },
  ],
});
