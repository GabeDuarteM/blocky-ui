import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { vi } from "vitest";
import { aggregateQueriesOverTime } from "~/server/logs/aggregation-utils";
import { observed } from "~/test/oracles";
import {
  expectedChart,
  HOUR,
  MINUTE,
  OFF_BOUNDARY,
  RANGE_NAMES,
  RANGES,
} from "./chart-model";
import { contains, kept } from "./filter-model";
import type { History, Plan } from "./log-histories";
import {
  BASE_HISTORY,
  BASE_ROW,
  historyArbitrary,
  kelvinHistory,
  resolve,
  WILDCARDS,
  wildcardRows,
} from "./log-histories";
import {
  eachProvider,
  isRecord,
  noError,
  PROVIDER_NAMES,
} from "./oracle-providers";

const unfiltered = (plan: Plan) =>
  Object.values(plan.chart).every((value) => value === undefined);

function chartStates(plan: Plan) {
  const { length, bucket } = RANGES[plan.range];
  const start = plan.now - length;
  const stamps = plan.rows.map((row) => Date.parse(row.requestTs));
  const states: string[] = [];
  if (stamps.includes(start)) {
    states.push("row at range start");
  }
  if (
    stamps.some(
      (time) =>
        time < start &&
        Math.floor(time / bucket) === Math.floor(start / bucket),
    )
  ) {
    states.push("row before the range in its first bucket");
  }
  if (plan.now % bucket === 0 && stamps.includes(plan.now)) {
    states.push("row at now on a bucket boundary");
  }
  if ((plan.now + 1) % bucket === 0) {
    states.push("query crosses a bucket boundary");
  }
  if (stamps.some((time) => time > plan.now)) {
    states.push("row newer than now");
  }
  if (
    stamps.some(
      (time) => Math.floor(time / bucket) > Math.floor(plan.now / bucket),
    )
  ) {
    states.push("row newer than the latest bucket");
  }
  if (
    [plan.chart.domain, plan.chart.client].some(
      (v) => v !== undefined && WILDCARDS.test(v),
    )
  ) {
    states.push("wildcard in chart filter");
  }
  return states;
}

const chartRows = (base: History, agesMs: number[]): History => ({
  ...base,
  agesMs,
  rows: agesMs.map((_, ageIndex) => ({ ...BASE_ROW, ageIndex })),
  filtersOn: [],
  range: "1h",
  chartOn: [],
});

const rowAtRangeStart = (base: History): History => ({
  ...chartRows(base, [HOUR, HOUR - 1, HOUR + 1]),
  clock: 0,
});

const rowBeforeRangeInFirstBucket = (base: History): History => ({
  ...chartRows(base, [HOUR + 1000, HOUR - 1000]),
  clock: OFF_BOUNDARY,
});

const rowAtNowOnBoundary = (base: History): History => ({
  ...chartRows(base, [0, MINUTE]),
  clock: 0,
});

const rowsNewerThanNow = (base: History): History => ({
  ...chartRows(base, [-1000, -10 * MINUTE, MINUTE]),
  clock: OFF_BOUNDARY,
});

const skew = chartRows({ ...BASE_HISTORY, clock: 2 * MINUTE }, [
  MINUTE,
  0,
  -2 * MINUTE,
  -7 * MINUTE,
]);

const scopedRows = (base: History, range: History["range"]): History => {
  const row = { ...BASE_ROW, questionName: "a.b", clientName: "aba" };
  return {
    ...base,
    range,
    agesMs: [RANGES[range].length, MINUTE],
    rows: [
      { ...row, responseType: "BLOCKED" },
      { ...row, ageIndex: 1, responseType: "CACHED", hostname: "h2" },
      { ...row, hostname: "h1" },
      { ...row, clientName: "bbb" },
      { ...row, questionName: "b.b" },
    ],
    filtersOn: ["excludedHostnames"],
    filterValues: { ...base.filterValues, excludedHostnames: ["h1"] },
    chartOn: ["domain", "client"],
    chartValues: { domain: { text: "A." }, client: { text: "bA" } },
  };
};

oracleProperty({
  id: "chart-buckets",
  owns: [
    "src/server/logs/mysql/provider.ts#MySQLLogProvider.getBucketExpression",
    "src/server/logs/sqlite/provider.ts#SQLiteLogProvider.getBucketExpression",
    "src/server/logs/postgres/provider.ts#PostgreSQLLogProvider.getBucketExpression",
    "src/server/logs/mysql/provider.ts#MySQLLogProvider.hostnameExpression",
    "src/server/logs/postgres/provider.ts#PostgreSQLLogProvider.formatDateTimeForFilter",
    "src/server/logs/sql/base-provider.ts#BaseSqlLogProvider.getQueriesOverTime",
    "src/server/logs/victorialogs/provider.ts#VictoriaLogsProvider.getQueriesOverTime",
    "src/server/logs/csv/provider.ts#CsvLogProvider.getQueriesOverTime",
    "src/server/logs/aggregation-utils.ts#aggregateQueriesOverTime",
    "src/server/logs/aggregation-utils.ts#fillQueriesOverTime",
    "src/server/logs/mysql/provider.ts#MySQLLogProvider.lowercaseFilterText",
    "src/server/logs/sqlite/provider.ts#compareIgnoringCase",
    "src/server/logs/sqlite/provider.ts#SQLiteLogProvider.containsIgnoringCase",
  ],
  law: {
    statement:
      "The chart covers the buckets from the range start through the time the request started, even if the clock advances during the query. Count matching rows by timestamp, including blocked and cached totals, and put future rows in the latest bucket. Apply hostname exclusions and literal, case-insensitive domain and client filters.",
    authority:
      "Dashboard query chart ranges, literal search filters and the decision to include clock skew in the latest bucket.",
    limits: "Rows are at most two hours newer than now.",
  },
  histories: {
    arbitrary: historyArbitrary,
    states: [
      "row at range start",
      "row before the range in its first bucket",
      "row at now on a bucket boundary",
      "query crosses a bucket boundary",
      "row newer than now",
      "row newer than the latest bucket",
      "wildcard in chart filter",
    ],
    runs: 30,
    fixedSeeds: [1],
    bases: 2,
    fixed: [
      { name: "ASCII filters match the Kelvin sign", history: kelvinHistory },
      { name: "clock skew within and beyond the latest bucket", history: skew },
      {
        name: "clock skew puts blocked and cached queries in tomorrow's log",
        history: {
          ...BASE_HISTORY,
          clock: "before midnight",
          agesMs: [MINUTE, -4 * MINUTE, -7 * MINUTE],
          rows: [
            BASE_ROW,
            { ...BASE_ROW, ageIndex: 1, responseType: "BLOCKED" },
            { ...BASE_ROW, ageIndex: 2, responseType: "CACHED" },
          ],
        },
      },
      {
        name: "clock advances one millisecond past the last bucket",
        history: { ...chartRows(skew, [HOUR]), clock: -1 },
      },
    ],
    constructed: [
      ...RANGE_NAMES.map((range) => ({
        name: `scoped chart for ${range}`,
        enters: ["row at range start"],
        build: (base: History) => scopedRows(base, range),
      })),
      {
        name: "row at range start",
        enters: ["row at range start"],
        build: rowAtRangeStart,
      },
      {
        name: "row before the range in its first bucket",
        enters: ["row before the range in its first bucket"],
        build: rowBeforeRangeInFirstBucket,
      },
      {
        name: "row at now on a bucket boundary",
        enters: ["row at now on a bucket boundary"],
        build: rowAtNowOnBoundary,
      },
      {
        name: "query crosses a bucket boundary",
        enters: ["query crosses a bucket boundary"],
        build: (base: History) => ({
          ...chartRows(base, [HOUR, 0, -1]),
          clock: -1,
        }),
      },
      {
        name: "rows newer than now",
        enters: ["row newer than now", "row newer than the latest bucket"],
        build: rowsNewerThanNow,
      },
      {
        name: "literal chart wildcards",
        enters: ["wildcard in chart filter"],
        build: wildcardRows,
      },
    ],
  },
  resolve,
  model: (plan) =>
    expectedChart(
      plan.rows.filter(
        (row) =>
          contains(row.questionName, plan.chart.domain) &&
          contains(row.clientName, plan.chart.client) &&
          kept(row, plan.chart.excludedHostnames),
      ),
      plan.range,
      plan.now,
    ),
  reached: (plan) => chartStates(plan),
  driver: async (plan, observe) => {
    if (unfiltered(plan)) {
      const clock = vi
        .spyOn(Date, "now")
        .mockReturnValueOnce(plan.now)
        .mockReturnValue(plan.now + 1);
      try {
        observe(
          "memory:chart",
          aggregateQueriesOverTime(plan.rows, plan.range),
        );
      } catch (error) {
        observe("memory:error", String(error));
      } finally {
        clock.mockRestore();
      }
    }
    await eachProvider(plan, observe, async (provider, record) => {
      const clock = vi.mocked(Date.now);
      clock.mockReturnValue(plan.now);
      const chart = provider.getQueriesOverTime({
        ...plan.chart,
        range: plan.range,
      });
      clock.mockReturnValue(plan.now + 1);
      record("chart", await chart);
    });
  },
  check: (plan, observations, expected) => {
    const law = "chart-buckets";
    return (
      noError(observations, law) ??
      [...PROVIDER_NAMES, ...(unfiltered(plan) ? ["memory"] : [])]
        .map((name) =>
          differs(
            `${name}:chart`,
            law,
            observed(observations, `${name}:chart`),
            expected,
          ),
        )
        .find((v) => v !== undefined) ??
      pass
    );
  },
  calibrations: [
    {
      name: "a chart that drops rows newer than now",
      law: "chart-buckets",
      history: { constructed: "rows newer than now" },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "csv:chart" && Array.isArray(o.value)
            ? {
                ...o,
                value: o.value.map((bucket: unknown, index, all) =>
                  index === all.length - 1 && isRecord(bucket)
                    ? { ...bucket, total: 0, blocked: 0, cached: 0 }
                    : bucket,
                ),
              }
            : o,
        ),
    },
  ],
});
