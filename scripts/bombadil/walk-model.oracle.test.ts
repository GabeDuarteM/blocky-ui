import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { logSamples } from "./log-samples";
import { walkReference } from "./walk-data";
import type { Change } from "./walk-model";
import { choose, expectedPage, initial } from "./walk-model";

const rows = Array.from(
  { length: 67 },
  (_, i) =>
    [
      ["example.test", "other.example.test", "blocked.test"][i % 3],
      `client-${i % 20}`,
      i % 2 ? "A" : "AAAA",
      i % 5 ? "RESOLVED" : "BLOCKED",
    ] as const,
);

function sample() {
  using db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE log_entries (request_ts INTEGER,question_name TEXT,client_name TEXT,question_type TEXT,response_type TEXT,client_ip TEXT,answer TEXT)",
  );
  const insert = db.prepare(
    "INSERT INTO log_entries VALUES(?,?,?,?,?,NULL,NULL)",
  );
  for (const [index, [domain, client, type, reason]] of rows.entries()) {
    insert.run(rows.length - index, domain ?? "", client, type, reason);
  }
  using directory = mkdtempDisposableSync(join(tmpdir(), "log-history-"));
  const file = join(directory.path, "reference.json");
  const fresh = walkReference(logSamples(db, false, file));
  using empty = new DatabaseSync(":memory:");
  const reused = walkReference(logSamples(empty, false, file));
  return [fresh, reused];
}

const change: fc.Arbitrary<Change> = fc.oneof(
  fc.record({ page: fc.integer({ min: 1, max: 3 }) }),
  fc.record({ mode: fc.constantFrom("all", "client", "domain", "contains") }),
  fc.record({ type: fc.constantFrom("All Types", "A", "AAAA", "TXT") }),
  fc.record({
    reason: fc.constantFrom(
      "All Reasons",
      "RESOLVED",
      "BLOCKED",
      "UNSUPPORTED",
    ),
  }),
  fc.record({ scope: fc.constantFrom("All", "Primary", "Secondary") }),
);
const switchBack: Change[] = [
  { page: 3 },
  { mode: "client" },
  { scope: "Secondary" },
  { scope: "Primary" },
  { mode: "all" },
];
oracleProperty({
  id: "bombadil-log-history",
  owns: [
    "scripts/bombadil/log-samples.ts#load",
    "scripts/bombadil/walk-model.ts#initial",
    "scripts/bombadil/walk-model.ts#choose",
    "scripts/bombadil/walk-model.ts#expectedPage",
    "scripts/bombadil/walk-data.ts#walkReference",
  ],
  law: {
    statement:
      "After every gesture, show the active server selection, retain the other filters, start changed selections at page one and show the selected ten newest-first records and full page count. A server without logs has one empty page. A second browser must get the same results without reading the database again. Missing reference data must identify the unsupported selection.",
    authority:
      "Query Logs filter labels and pagination on the two-server synthetic dashboard.",
    limits:
      "The first three ten-row windows. The driver also accepts out-of-range page requests to check empty slices.",
  },
  histories: {
    arbitrary: fc.array(change, { maxLength: 14 }),
    fixedSeeds: [1],
    runs: 25,
    bases: 2,
    fixed: [
      {
        name: "filter missing from the fixture",
        history: [{ reason: "UNSUPPORTED" }],
      },
      { name: "secondary hides primary until restored", history: switchBack },
      {
        name: "third page survives sampling before filters reset it",
        history: [
          { page: 3 },
          { type: "AAAA" },
          { page: 2 },
          { reason: "BLOCKED" },
          { mode: "contains" },
          { mode: "domain" },
        ],
      },
      { name: "missing record type", history: [{ type: "TXT" }] },
    ],
    states: ["hidden history"],
    constructed: [
      {
        name: "exclude the only log source",
        enters: ["hidden history"],
        build: (history) => [...history.slice(1), { scope: "Secondary" }],
      },
    ],
  },
  reached: (history) =>
    history.some((action) => "scope" in action && action.scope === "Secondary")
      ? ["hidden history"]
      : [],
  model: (history) => {
    let reason = "All Reasons",
      type = "All Types",
      mode = "all",
      scope = "All";
    const expected = [{ page: 1 }, ...history].map((action) => {
      if ("scope" in action) {
        ({ scope } = action);
      }
      if ("reason" in action) {
        ({ reason } = action);
      }
      if ("type" in action) {
        ({ type } = action);
      }
      if ("mode" in action) {
        ({ mode } = action);
      }
      const page = "page" in action ? action.page : 1;
      if (reason === "UNSUPPORTED" && scope !== "Secondary") {
        return `Missing filter sample for logs / ${mode} / ${reason} / ${type}`;
      }
      const matching = rows.filter(
        ([name, client, record, result]) =>
          scope !== "Secondary" &&
          (reason === "All Reasons" || result === reason) &&
          (type === "All Types" || record === type) &&
          (mode !== "contains" || name?.endsWith("example.test")) &&
          (mode !== "domain" || name === "example.test") &&
          (mode !== "client" || client.startsWith("client-1")),
      );
      const pages = Map.groupBy(
        matching,
        (_row, index) => Math.floor(index / 10) + 1,
      );
      return {
        serverLabel:
          scope === "All" ? "Showing: All servers" : "Showing: 1 server",
        pages: pages.size || 1,
        rows: pages.get(page) ?? [],
      };
    });
    return [expected, expected];
  },
  driver: (history, observe) => {
    try {
      for (const reference of sample()) {
        let selected = initial;
        const results: (ReturnType<typeof expectedPage> | string)[] = [
          expectedPage(reference, selected),
        ];
        for (const action of history) {
          selected = choose(selected, action);
          try {
            results.push(expectedPage(reference, selected));
          } catch (error) {
            results.push(
              error instanceof Error ? error.message : String(error),
            );
          }
        }
        observe("pages", results);
      }
    } catch (error) {
      observe("pages", String(error));
    }
  },
  check: (_, trace, model) =>
    differs(
      "page",
      "bombadil-log-history",
      trace.map((step) => step.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "stale rows after switching servers",
      law: "bombadil-log-history",
      history: { fixed: "secondary hides primary until restored" },
      corrupt: (trace) =>
        trace.map((step) => ({
          ...step,
          value: Array.isArray(step.value)
            ? step.value.map((page, i) =>
                i === 3 && Array.isArray(step.value) ? step.value[2] : page,
              )
            : step.value,
        })),
    },
  ],
});
