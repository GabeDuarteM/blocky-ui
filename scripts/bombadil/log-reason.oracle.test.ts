import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { matchingReasons } from "./log-reason";

const live = "special-use domain name";
const labels = new Map([
  [live, "SPECIAL"],
  ["special", "SPECIAL"],
  ["custom dns", "CUSTOMDNS"],
  ["cached", "CACHED"],
  ["blocked", "BLOCKED"],
]);
const merged = { filter: "SPECIAL", rows: [live, "special"] };
const other = { filter: "SPECIAL", rows: ["special", "cached"] };

oracleProperty({
  id: "bombadil-reason-filter",
  owns: ["scripts/bombadil/log-reason.ts#matchingReasons"],
  law: {
    statement:
      "Every visible reason must belong to the selected response type, including when live and historical rows share a page.",
    authority:
      "Blocky 0.35 labels SPECIAL as special-use domain name in the live query log. Synthetic rows use the response type.",
    limits: "Reason badges from the local multi-source campaign.",
  },
  histories: {
    arbitrary: fc.record({
      filter: fc.constantFrom("All Reasons", ...labels.values()),
      rows: fc.array(fc.constantFrom(...labels.keys()), { maxLength: 10 }),
    }),
    fixedSeeds: [1],
    runs: 40,
    bases: 2,
    fixed: [
      { name: "live and historical special responses", history: merged },
      { name: "cached response under special", history: other },
      {
        name: "live special under cached",
        history: { filter: "CACHED", rows: [live] },
      },
      {
        name: "custom DNS label",
        history: { filter: "CUSTOMDNS", rows: ["custom dns"] },
      },
    ],
    states: ["unfiltered"],
    constructed: [
      {
        name: "clear filter with both sources visible",
        enters: ["unfiltered"],
        build: ({ rows }) => ({
          filter: "All Reasons",
          rows: [...merged.rows, ...rows.slice(0, 8)],
        }),
      },
    ],
  },
  reached: ({ filter }) => (filter === "All Reasons" ? ["unfiltered"] : []),
  model: ({ filter, rows }) =>
    filter === "All Reasons" ||
    rows.every((label) => labels.get(label) === filter),
  driver: ({ filter, rows }, observe) => {
    observe("matches", matchingReasons(filter, rows));
  },
  check: (_, trace, expected) =>
    differs("matches", "bombadil-reason-filter", trace[0]?.value, expected) ??
    pass,
  calibrations: [
    {
      name: "accept a page when only the first row matches",
      law: "bombadil-reason-filter",
      history: { fixed: "cached response under special" },
      corrupt: (trace) => trace.map((item) => ({ ...item, value: true })),
    },
  ],
});
