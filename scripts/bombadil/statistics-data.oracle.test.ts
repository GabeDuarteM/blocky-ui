import { DatabaseSync } from "node:sqlite";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import {
  expectedChart,
  RANGE_NAMES,
  RANGES,
} from "../../src/server/logs/__tests__/chart-model";
import type { ArbitraryValue } from "../../src/test/oracles";
import { chartData, rankings } from "./statistics-data";

const now = Date.parse("2026-12-13T08:06:15.192Z");
const history = fc.record({
  range: fc.constantFrom(...RANGE_NAMES),
  offset: fc.integer({ min: -12, max: 14 }),
  extra: fc.array(fc.integer({ min: 0, max: 86_400_000 }), { maxLength: 10 }),
});
type History = ArbitraryValue<typeof history>;

function queries({ range, extra }: History) {
  const { length, bucket } = RANGES[range];
  return [
    0,
    now % bucket,
    (now % bucket) + 1,
    length,
    length + 1,
    ...extra,
  ].map((age, i) => ({
    requestTs: new Date(now - age).toISOString(),
    responseType: i % 2 ? "CACHED" : "BLOCKED",
  }));
}

oracleProperty({
  id: "bombadil-statistics-time",
  owns: [
    "scripts/bombadil/statistics-data.ts#chartData",
    "scripts/bombadil/statistics-data.ts#rankings",
  ],
  law: {
    statement:
      "Equivalent timestamp spellings place each query in the same UTC chart bucket and ranking window, including the exact lower bound.",
    authority: "Query Logs chart model and dashboard time ranges.",
    limits:
      "One domain and client, whole-hour offsets, cached and blocked results.",
  },
  histories: {
    arbitrary: history,
    runs: 15,
    bases: 2,
    fixedSeeds: [1],
    fixed: [
      {
        name: "newest query ending in Z counted in final hour",
        history: { range: "24h", offset: 2, extra: [] },
      },
      {
        name: "offset crosses midnight at the window boundary",
        history: { range: "1h", offset: -10, extra: [] },
      },
    ],
    states: ["crosses day"],
    constructed: [
      {
        name: "previous local day",
        enters: ["crosses day"],
        build: (input) => ({ ...input, offset: -11 }),
      },
    ],
  },
  reached: ({ offset }) => (offset < -8 ? ["crosses day"] : []),
  model: (input) => {
    const chart = expectedChart(queries(input), input.range, now);
    return {
      buckets: chart.map(({ time, total, blocked, cached }) => [
        time,
        total,
        blocked,
        cached,
      ]),
      total: chart.reduce((sum, row) => sum + row.total, 0),
      blocked: chart.reduce((sum, row) => sum + row.blocked, 0),
    };
  },
  driver: (input, observe) => {
    using db = new DatabaseSync(":memory:");
    db.exec(
      "CREATE TABLE log_entries (request_ts TEXT, response_type TEXT, question_name TEXT, client_name TEXT)",
    );
    const add = db.prepare(
      "INSERT INTO log_entries VALUES (?, ?, 'example.test', 'client-1')",
    );
    const { offset, range } = input;
    const zone =
      (offset < 0 ? "-" : "+") +
      String(Math.abs(offset)).padStart(2, "0") +
      ":00";
    for (const [i, row] of queries(input).entries()) {
      const local = new Date(
        Date.parse(row.requestTs) + offset * 3_600_000,
      ).toISOString();
      const formats = [
        row.requestTs,
        row.requestTs.slice(0, -1).replace("T", " "),
        local.slice(0, -1) + zone,
      ];
      add.run(formats[i % 3] ?? row.requestTs, row.responseType);
    }
    try {
      const chart = chartData(db, now, range, {
        kind: "Domain",
        value: "EXAMPLE",
      });
      const ranks = rankings(db, now, range, "Domain");
      observe("statistics", {
        buckets: chart.map(({ time, Total, Blocked, Cached }) => [
          time,
          Total,
          Blocked,
          Cached,
        ]),
        total: ranks.All.total,
        blocked: ranks.Blocked.total,
      });
    } catch (error) {
      observe("error", String(error));
    }
  },
  check: (_, trace, expected) =>
    differs("statistics", "time", trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "lost latest query",
      history: { fixed: "newest query ending in Z counted in final hour" },
      law: "time",
      corrupt: () => [
        {
          checkpoint: "statistics",
          value: { buckets: [], total: 0, blocked: 0 },
        },
      ],
    },
  ],
});
