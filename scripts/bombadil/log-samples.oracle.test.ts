import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { firstLogRows, logSamples } from "./log-samples";

const history = fc.record({
  count: fc.integer({ min: 1, max: 500 }),
  exhaustive: fc.boolean(),
  unsupported: fc.constantFrom(null, "type", "reason"),
});

oracleProperty({
  id: "bombadil-log-samples",
  owns: [
    "scripts/bombadil/log-samples.ts#logSamples",
    "scripts/bombadil/log-samples.ts#collect",
    "scripts/bombadil/log-samples.ts#sample",
    "scripts/bombadil/log-samples.ts#firstLogRows",
    "scripts/bombadil/log-samples.ts#counts",
  ],
  law: {
    statement:
      "A second browser must see the newest ten timestamps and, on exhaustive runs, the last partial or full page. Standard runs keep only the first three ten-row windows for walks. Reject unsupported records anywhere, missing selections and unavailable offsets. Literal contains searches return the ten newest matches in the whole fixture, independent of the 100-row pagination preview.",
    authority:
      "Local dashboard campaign, standard and exhaustive pagination with a shared synthetic fixture.",
    limits:
      "Unique timestamps, two clients, ASCII case folding and at most one unsupported record.",
  },
  work: { ratio: 1.02 },
  histories: {
    arbitrary: history,
    fixedSeeds: [1],
    runs: 15,
    bases: 2,
    fixed: [
      {
        name: "fourth page omitted",
        history: { count: 320, exhaustive: false, unsupported: null },
      },
      {
        name: "last partial page",
        history: { count: 301, exhaustive: true, unsupported: null },
      },
      {
        name: "unexpected record",
        history: { count: 1, exhaustive: false, unsupported: "type" },
      },
      {
        name: "unsupported type after all sample offsets",
        history: { count: 320, exhaustive: false, unsupported: "type" },
      },
      {
        name: "unsupported reason after all sample offsets",
        history: { count: 320, exhaustive: false, unsupported: "reason" },
      },
      {
        name: "literal percent first matches at offset 100",
        history: { count: 112, exhaustive: false, unsupported: null },
      },
    ],
    states: ["last full page"],
    constructed: [
      {
        name: "last full page of ten",
        enters: ["last full page"],
        build: (input) => ({
          ...input,
          count: 310,
          exhaustive: true,
          unsupported: null,
        }),
      },
    ],
  },
  reached: ({ count, exhaustive, unsupported }) =>
    !unsupported && exhaustive && count % 10 === 0 ? ["last full page"] : [],
  model: ({ count, exhaustive, unsupported }) => {
    if (unsupported) {
      return [
        unsupported === "type"
          ? "Unsupported fixture record type: INVALID"
          : "Unsupported fixture response type: INVALID",
      ];
    }
    const timestamps = Array.from({ length: count }, (_, i) =>
      String(count - i),
    );
    return [
      count,
      timestamps.slice(0, 10),
      timestamps.slice(0, 100),
      timestamps.filter((stamp) => Number(stamp) <= 12).slice(0, 10),
      exhaustive
        ? timestamps.slice(-(count % 10 || 10))
        : `Missing expected query at offset ${Math.min(30, count)} of ${count}`,
      ...(exhaustive
        ? ["Missing fixture group logs / all / All Reasons / INVALID"]
        : []),
    ];
  },
  driver: ({ count, exhaustive, unsupported }, observe) => {
    using directory = mkdtempDisposableSync(join(tmpdir(), "log-samples-"));
    const path = join(directory.path, "samples.json");
    using db = new DatabaseSync(":memory:");
    db.prepare(`CREATE TABLE log_entries AS
      WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i < ?)
      SELECT i AS request_ts, CASE WHEN i <= 12 THEN 'Percent%.example.test' ELSE 'percentile.example.test' END AS question_name, 'client-' || (1 + i % 2) AS client_name,
        CASE WHEN i = 1 THEN ? ELSE 'A' END AS question_type,
        CASE WHEN i = 1 THEN ? ELSE 'RESOLVED' END AS response_type, NULL AS client_ip, NULL AS answer FROM seq`).run(
      count,
      unsupported === "type" ? "INVALID" : "A",
      unsupported === "reason" ? "INVALID" : "RESOLVED",
    );
    using empty = new DatabaseSync(":memory:");
    try {
      logSamples(db, exhaustive, path);
      const lookup = logSamples(empty, exhaustive, path);
      const group = lookup("all");
      observe("total", group.count);
      observe(
        "first",
        group.page().map((row) => row.timestamp),
      );
      observe(
        "preview",
        firstLogRows(db).map((row) => row.timestamp),
      );
      observe(
        "contains",
        firstLogRows(db, "percent%").map((row) => row.timestamp),
      );
      const start = exhaustive
        ? Math.floor((count - 1) / 10) * 10
        : Math.min(30, count);
      observe(
        "last",
        group
          .page(start, exhaustive ? count : start + 1)
          .map((row) => row.timestamp),
      );
      lookup("all", "All Reasons", "INVALID");
    } catch (error) {
      observe("error", error instanceof Error ? error.message : String(error));
    }
  },
  check: (_, trace, model) =>
    differs(
      "records",
      "bombadil-log-samples",
      trace.map((step) => step.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "last page missing after reuse",
      law: "bombadil-log-samples",
      history: { fixed: "last partial page" },
      corrupt: (trace) => trace.filter((item) => item.checkpoint !== "last"),
    },
  ],
});
