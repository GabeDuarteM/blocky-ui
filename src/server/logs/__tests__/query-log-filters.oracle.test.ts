import { isDeepStrictEqual } from "node:util";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";
import { normalizeLogTimestamp } from "~/server/logs/timestamp";
import type { LogEntry, QueryLogFilters } from "~/server/logs/types";
import { HOUR } from "./chart-model";
import type { GeneratedRow, History, Plan, PlanRow } from "./log-histories";
import {
  BASE_HISTORY,
  BASE_ROW,
  contains,
  FILTER_KEYS,
  historyArbitrary,
  kelvinHistory,
  kept,
  lower,
  NON_ASCII,
  RESPONSE_TYPES,
  resolve,
  WILDCARDS,
  wildcardRows,
} from "./log-histories";
import type { ProviderName } from "./oracle-providers";
import {
  BASE_NOW,
  eachProvider,
  finishReads,
  isRecord,
  mysqlWithRows,
  noError,
  observed,
  PROVIDER_NAMES,
} from "./oracle-providers";
import { makeEntry } from "./setup";

type FilterKey = (typeof FILTER_KEYS)[number];

const FILTER_RULES = {
  search: (row, filters) => contains(row.questionName, filters.search),
  domain: (row, filters) =>
    filters.domain === undefined ||
    (row.questionName !== null &&
      lower(row.questionName) === lower(filters.domain)),
  client: (row, filters) => contains(row.clientName, filters.client),
  responseType: (row, filters) =>
    filters.responseType === undefined ||
    row.responseType === filters.responseType,
  questionType: (row, filters) =>
    filters.questionType === undefined ||
    row.questionType === filters.questionType,
  excludedHostnames: (row, filters) => kept(row, filters.excludedHostnames),
} satisfies Record<
  FilterKey,
  (row: PlanRow, filters: QueryLogFilters) => boolean
>;

function matchesLogFilters(
  row: PlanRow,
  filters: QueryLogFilters,
  skip?: FilterKey,
) {
  return FILTER_KEYS.every(
    (key) => key === skip || FILTER_RULES[key](row, filters),
  );
}

const SQL_PROVIDER = {
  sqlite: true,
  mysql: true,
  postgres: true,
  csv: false,
  csvClient: false,
  victorialogs: false,
};
const shown = (row: PlanRow, provider: ProviderName) => ({
  ...row,
  id: provider === "mysql" ? row.id : null,
  effectiveTldp: SQL_PROVIDER[provider] ? row.effectiveTldp : null,
});

const newestFirst = (a: PlanRow, b: PlanRow) =>
  Date.parse(b.requestTs) - Date.parse(a.requestTs);

function matchingRows(plan: Plan) {
  return plan.rows
    .filter((row) => matchesLogFilters(row, plan.filters))
    .sort(newestFirst);
}

function boundaries(plan: Plan) {
  return matchingRows(plan)
    .slice(0, 5)
    .flatMap((row) => {
      const timestamp = Date.parse(row.requestTs);
      return [timestamp, timestamp + 1];
    });
}

function expectedLogs(plan: Plan) {
  const matching = matchingRows(plan);
  const page = matching.slice(plan.offset, plan.offset + plan.limit);
  return {
    count: matching.length,
    snapshot: plan.rows.length,
    snapshotIds: matching
      .filter((row) => row.id <= Math.floor(plan.rows.length / 2))
      .sort((a, b) => newestFirst(a, b) || b.id - a.id)
      .map((row) => row.id),
    since: boundaries(plan).map(
      (time) =>
        matching.filter((row) => Date.parse(row.requestTs) >= time).length,
    ),
    pageStamps: page.map((row) => row.requestTs),
    rows: matching,
  };
}

function checkRows(
  name: ProviderName,
  kind: "page" | "walk",
  actual: unknown,
  expected: PlanRow[],
) {
  const key = `${name}:${kind}`;
  const law = `query-log-${kind}`;
  const remaining = expected.map((row) => shown(row, name));
  if (!Array.isArray(actual)) {
    return differs(key, law, actual, remaining);
  }
  for (const row of actual) {
    const index = remaining.findIndex((entry) => isDeepStrictEqual(entry, row));
    if (index < 0) {
      return differs(
        key,
        law,
        row,
        remaining,
        "unexpected, changed or repeated row",
      );
    }
    remaining.splice(index, 1);
  }
  if (kind === "walk" && remaining.length > 0) {
    return differs(key, law, [], remaining, "the walk skipped rows");
  }
}

const project = (entry: LogEntry) => ({
  id: entry.id ?? null,
  clientIp: entry.clientIp,
  requestTs: normalizeLogTimestamp(entry.requestTs),
  questionName: entry.questionName,
  clientName: entry.clientName,
  hostname: entry.hostname,
  responseType: entry.responseType,
  questionType: entry.questionType,
  durationMs: entry.durationMs,
  reason: entry.reason,
  answer: entry.answer,
  responseCode: entry.responseCode,
  effectiveTldp: entry.effectiveTldp,
});

function logStates(plan: Plan) {
  const matching = matchingRows(plan);
  const states: string[] = [];
  const cut = (index: number) =>
    index > 0 &&
    index < matching.length &&
    matching[index - 1]?.requestTs === matching[index]?.requestTs;
  if (cut(plan.offset) || cut(plan.offset + plan.limit)) {
    states.push("tie at page boundary");
  }
  const texts = [plan.filters.search, plan.filters.domain, plan.filters.client];
  if (
    matching.length > 0 &&
    texts.some((v) => v !== undefined && NON_ASCII.test(v))
  ) {
    states.push("non-ascii filter matches");
  }
  if (texts.some((v) => v !== undefined && WILDCARDS.test(v))) {
    states.push("wildcard in filter");
  }
  if (plan.limit === 0) {
    states.push("empty page size");
  }
  for (const key of FILTER_KEYS) {
    const others = plan.rows.filter((row) =>
      matchesLogFilters(row, plan.filters, key),
    );
    if (
      plan.filters[key] !== undefined &&
      others.some((row) => FILTER_RULES[key](row, plan.filters)) &&
      others.some((row) => !FILTER_RULES[key](row, plan.filters))
    ) {
      states.push(`${key} narrows`);
    }
  }
  return states;
}

const tieRows = (base: History): History => ({
  ...base,
  agesMs: [HOUR],
  rows: RESPONSE_TYPES.flatMap((responseType) => [
    { ...BASE_ROW, responseType },
    { ...BASE_ROW, responseType, questionType: "AAAA" },
  ]).slice(0, 6),
  filtersOn: [],
  offset: 2,
  limit: 3,
});

const nonAsciiRows = (base: History): History => ({
  ...base,
  rows: [
    { ...BASE_ROW, questionName: "Äb", clientName: "Ö" },
    { ...BASE_ROW, questionName: "äb", clientName: "ö" },
    { ...BASE_ROW, questionName: "ab", clientName: "Ö" },
  ],
  filtersOn: ["search", "client"],
  filterValues: {
    ...base.filterValues,
    search: { text: "Äb" },
    client: { text: "Ö" },
  },
  offset: 0,
  limit: 8,
});

const emptyPageSize = (base: History): History => ({
  ...base,
  rows: base.rows.length > 0 ? base.rows : [BASE_ROW],
  filtersOn: [],
  offset: 0,
  limit: 0,
});

const narrowedBy =
  (
    key: FilterKey,
    rows: Partial<GeneratedRow>[],
    values: Partial<History["filterValues"]>,
  ) =>
  (base: History): History => ({
    ...base,
    rows: rows.map((row) => ({ ...BASE_ROW, ...row })),
    filtersOn: [key],
    filterValues: { ...base.filterValues, ...values },
    offset: 0,
    limit: 8,
  });

const NARROWING = {
  search: narrowedBy(
    "search",
    [{ questionName: "ab" }, { questionName: "b" }],
    {
      search: { text: "A" },
    },
  ),
  domain: narrowedBy(
    "domain",
    [{ questionName: "Äb" }, { questionName: "Äbb" }],
    {
      domain: { text: "äb" },
    },
  ),
  client: narrowedBy(
    "client",
    [{ clientName: "ab" }, { clientName: "b" }, { clientName: "Äb" }],
    {
      client: { text: "A" },
    },
  ),
  responseType: narrowedBy(
    "responseType",
    [{ responseType: "BLOCKED" }, { responseType: "RESOLVED" }],
    { responseType: "BLOCKED" },
  ),
  questionType: narrowedBy(
    "questionType",
    [{ questionType: "AAAA" }, { questionType: "A" }],
    {
      questionType: "AAAA",
    },
  ),
  excludedHostnames: narrowedBy(
    "excludedHostnames",
    [{ hostname: null }, { hostname: "h1" }, { hostname: "h2" }],
    { excludedHostnames: ["h1"] },
  ),
} satisfies Record<FilterKey, (base: History) => History>;

const scopedHistory = (base: History): History => ({
  ...base,
  agesMs: [0, 1, 2, 3, 4, 5],
  rows: Array.from({ length: 16 }, (_, index) => ({
    ...BASE_ROW,
    ageIndex: index % 6,
    hostname: index % 4 === 0 ? "h1" : null,
    questionType: index % 3 === 0 ? "AAAA" : "A",
  })),
  filtersOn: ["excludedHostnames", "questionType"],
  filterValues: {
    ...base.filterValues,
    excludedHostnames: ["h1"],
    questionType: "A",
  },
  offset: 2,
  limit: 5,
});

const logHistories = {
  arbitrary: historyArbitrary,
  states: [
    "tie at page boundary",
    "non-ascii filter matches",
    "wildcard in filter",
    "empty page size",
    ...FILTER_KEYS.map((key) => `${key} narrows`),
  ],
  runs: 30,
  fixedSeeds: [1],
  bases: 2,
  fixed: [
    {
      name: "one client makes multiple queries across pages",
      history: {
        ...BASE_HISTORY,
        agesMs: [0, 1000],
        rows: ["a.a", "b.a", "a.b", "b.b"].map((questionName, ageIndex) => ({
          ...BASE_ROW,
          questionName,
          ageIndex,
        })),
        limit: 3,
      },
    },
    {
      name: "snapshot timestamps run opposite to insertion order",
      history: {
        ...BASE_HISTORY,
        agesMs: [0, 1000, 2000, 3000],
        rows: Array.from({ length: 8 }, (_, index) => ({
          ...BASE_ROW,
          ageIndex: index % 4,
        })),
      },
    },
    { name: "ASCII filters match the Kelvin sign", history: kelvinHistory },
    {
      name: "exact domain with a pre-existing SQLite lower index",
      history: narrowedBy(
        "domain",
        [{ questionName: "Ä" }, { questionName: "ä" }, { questionName: "a" }],
        { domain: { text: "Ä" } },
      )(BASE_HISTORY),
    },
    ...["ss", "ß"].map((client, index) => ({
      name: `client filter ${client} with collation-equivalent names`,
      history: narrowedBy(
        "client",
        Array.from({ length: 24 }, (_, i) => ({
          clientName: (i + index) % 2 ? "ss" : "ß",
        })),
        { client: { text: client } },
      )(BASE_HISTORY),
    })),
  ],
  constructed: [
    {
      name: "scoped timestamp boundaries",
      enters: ["excludedHostnames narrows", "questionType narrows"],
      build: scopedHistory,
    },
    {
      name: "tie cut by the page",
      enters: ["tie at page boundary"],
      build: tieRows,
    },
    {
      name: "non-ascii case",
      enters: ["non-ascii filter matches"],
      build: nonAsciiRows,
    },
    {
      name: "literal wildcards",
      enters: ["wildcard in filter"],
      build: wildcardRows,
    },
    {
      name: "empty page size",
      enters: ["empty page size"],
      build: emptyPageSize,
    },
    ...FILTER_KEYS.map((key) => ({
      name: `${key} narrows`,
      enters: [`${key} narrows`],
      build: NARROWING[key],
    })),
  ],
};

const LOG_AUTHORITY =
  "Query log filters match text literally ignoring case, and each matching row appears once across pages.";

oracleProperty({
  id: "query-log-page",
  owns: [
    "src/server/logs/mysql/provider.ts#MySQLLogProvider.hostnameExpression",
    "src/server/logs/postgres/provider.ts#PostgreSQLLogProvider.formatDateTimeForFilter",
    "src/server/logs/sql/base-provider.ts#BaseSqlLogProvider.getQueryLogSnapshot",
    "src/server/logs/sql/base-provider.ts#BaseSqlLogProvider.getQueryLogCountSince",
    "src/server/logs/sql/base-provider.ts#BaseSqlLogProvider.getQueryLogs",
    "src/server/logs/mysql/provider.ts#MySQLLogProvider.getQueryLogRows",
    "src/server/logs/csv/provider.ts#CsvLogProvider.getQueryLogs",
    "src/server/logs/victorialogs/provider.ts#VictoriaLogsProvider.getQueryLogs",
    "src/server/logs/sql/base-provider.ts#BaseSqlLogProvider.getQueryLogRows",
    "src/server/logs/sql/base-provider.ts#BaseSqlLogProvider.getQueryLogCount",
    "src/server/logs/victorialogs/provider.ts#VictoriaLogsProvider.getQueryLogRows",
    "src/server/logs/victorialogs/provider.ts#VictoriaLogsProvider.getQueryLogCount",
    "src/server/logs/csv/provider.ts#CsvLogProvider.getQueryLogRows",
    "src/server/logs/csv/provider.ts#CsvLogProvider.getQueryLogCount",
    "src/server/logs/mysql/provider.ts#MySQLLogProvider.clientFilter",
    "src/server/logs/mysql/provider.ts#MySQLLogProvider.lowercaseFilterText",
    "src/server/logs/sqlite/provider.ts#compareIgnoringCase",
    "src/server/logs/sqlite/provider.ts#SQLiteLogProvider.containsIgnoringCase",
    "src/server/logs/sqlite/provider.ts#SQLiteLogProvider.equalsIgnoringCase",
  ],
  law: {
    statement:
      "Pages return matching rows newest first with their original fields and the full count. Timestamp and snapshot bounds include rows exactly on the boundary.",
    authority: LOG_AUTHORITY,
    limits:
      "Timestamp ties are free except in MySQL snapshots, where higher IDs come first. Log sets stay below the 65,536 rows where MySQL switches to its recent-window search. CSV and VictoriaLogs rows carry no effectiveTldp. Empty names, tabs and newlines are not generated.",
  },
  histories: logHistories,
  resolve,
  model: (plan) => expectedLogs(plan),
  reached: (plan) => logStates(plan),
  driver: (plan, observe) =>
    eachProvider(plan, observe, async (provider, record) => {
      const options = {
        ...plan.filters,
        offset: plan.offset,
        limit: plan.limit,
      };
      const page = await provider.getQueryLogs(options);
      record("count", page.totalCount);
      record("page", page.items.map(project));
      if (plan.filters.excludedHostnames) {
        record("unscoped", await provider.getQueryLogCount({}));
      }
      const countSince = provider.getQueryLogCountSince?.bind(provider);
      if (countSince) {
        record(
          "since",
          await finishReads(
            boundaries(plan).map((time) =>
              countSince(plan.filters, new Date(time)),
            ),
          ),
        );
      }
      const snapshot = await provider.getQueryLogSnapshot?.();
      if (snapshot !== undefined) {
        record("snapshot", snapshot);
        const frozen = await provider.getQueryLogs({
          ...plan.filters,
          limit: plan.rows.length,
          offset: 0,
          maxId: Math.floor(snapshot / 2),
        });
        const slice = await provider.getQueryLogRows({
          ...plan.filters,
          limit: 5,
          offset: 2,
          maxId: Math.floor(snapshot / 2),
        });
        record(
          "slice",
          slice.map((row) => row.id),
        );
        record("frozen", {
          count: frozen.totalCount,
          ids: frozen.items.map((row) => row.id),
        });
      }
    }),
  check: (plan, observations, expected) => {
    const law = "query-log-page";
    const failure =
      noError(observations, law) ??
      differs(
        "mysql:snapshot",
        law,
        observed(observations, "mysql:snapshot"),
        expected.snapshot,
      ) ??
      differs("mysql:frozen", law, observed(observations, "mysql:frozen"), {
        count: expected.snapshotIds.length,
        ids: expected.snapshotIds,
      }) ??
      differs(
        "mysql:slice",
        law,
        observed(observations, "mysql:slice"),
        expected.snapshotIds.slice(2, 7),
      );
    if (failure) {
      return failure;
    }
    for (const name of PROVIDER_NAMES) {
      const page = observed(observations, `${name}:page`);
      const rows = Array.isArray(page) ? page : [];
      const verdict =
        differs(
          `${name}:unscoped`,
          law,
          observed(observations, `${name}:unscoped`),
          plan.filters.excludedHostnames ? plan.rows.length : undefined,
        ) ??
        differs(
          `${name}:since`,
          law,
          observed(observations, `${name}:since`),
          SQL_PROVIDER[name] ? expected.since : undefined,
        ) ??
        differs(
          `${name}:count`,
          law,
          observed(observations, `${name}:count`),
          expected.count,
        ) ??
        differs(
          `${name}:page`,
          law,
          rows.map((row) => (isRecord(row) ? row.requestTs : undefined)),
          expected.pageStamps,
          "the page holds the wrong timestamps, or the wrong number of rows",
        ) ??
        checkRows(name, "page", page, expected.rows);
      if (verdict) {
        return verdict;
      }
    }
    return pass;
  },
  calibrations: [
    {
      name: "snapshot page ordered by ID instead of timestamp",
      law: "query-log-page",
      history: { fixed: "snapshot timestamps run opposite to insertion order" },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "mysql:slice" ? { ...item, value: [2, 1] } : item,
        ),
    },
    {
      name: "a page that drops its last row",
      law: "query-log-page",
      history: { constructed: "tie cut by the page" },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "csv:page" && Array.isArray(o.value)
            ? { ...o, value: o.value.slice(0, -1) }
            : o,
        ),
    },
  ],
});

oracleProperty({
  id: "query-log-walk",
  owns: [
    "src/server/logs/sql/base-provider.ts#BaseSqlLogProvider.getQueryLogRows",
    "src/server/logs/sql/base-provider.ts#BaseSqlLogProvider.getQueryLogCount",
    "src/server/logs/victorialogs/provider.ts#VictoriaLogsProvider.getQueryLogRows",
    "src/server/logs/victorialogs/provider.ts#VictoriaLogsProvider.getQueryLogCount",
    "src/server/logs/csv/provider.ts#CsvLogProvider.getQueryLogRows",
    "src/server/logs/csv/provider.ts#CsvLogProvider.getQueryLogCount",
    "src/server/logs/mysql/provider.ts#MySQLLogProvider.clientFilter",
    "src/server/logs/mysql/provider.ts#MySQLLogProvider.lowercaseFilterText",
    "src/server/logs/sqlite/provider.ts#compareIgnoringCase",
    "src/server/logs/sqlite/provider.ts#SQLiteLogProvider.containsIgnoringCase",
    "src/server/logs/sqlite/provider.ts#SQLiteLogProvider.equalsIgnoringCase",
  ],
  law: {
    statement:
      "For every log set, filter combination and page size of at least one, reading pages from offset 0 in steps of the page size returns every matching row exactly once.",
    authority: LOG_AUTHORITY,
    limits:
      "The walk reads the same unchanged log set. A page size of 0 is read as 1.",
  },
  histories: logHistories,
  resolve,
  model: matchingRows,
  reached: (plan) => logStates(plan),
  driver: (plan, observe) =>
    eachProvider(plan, observe, async (provider, record) => {
      const limit = Math.max(1, plan.limit);
      const rows: LogEntry[] = [];
      const count = plan.rows.length;
      for (let offset = 0; offset <= count; offset += limit) {
        // biome-ignore lint/performance/noAwaitInLoops: Pages are read in order, like the table does.
        const page = await provider.getQueryLogRows({
          ...plan.filters,
          offset,
          limit,
        });
        rows.push(...page);
        if (page.length < limit) {
          break;
        }
      }
      record("walk", rows.map(project));
    }),
  check: (_plan, observations, expected) => {
    const law = "query-log-walk";
    return (
      noError(observations, law) ??
      PROVIDER_NAMES.map((name) =>
        checkRows(
          name,
          "walk",
          observed(observations, `${name}:walk`),
          expected,
        ),
      ).find((v) => v !== undefined) ??
      pass
    );
  },
  calibrations: [
    {
      name: "a walk that replaces a query with another from the same IP",
      law: "query-log-walk",
      history: { fixed: "one client makes multiple queries across pages" },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "sqlite:walk" && Array.isArray(o.value)
            ? { ...o, value: [o.value[0], ...o.value.slice(0, -1)] }
            : o,
        ),
    },
  ],
});

const literalFilters = [
  '"',
  "[",
  "|",
  "\\",
  "%",
  "_",
  "my_host",
  "my_laptop",
  "google%com",
  "google\\.com",
  "goo.le",
  "!google.com",
  "E.COM",
  "LAPTOP",
  "unknown",
];
const names = [
  "google.com",
  "my_host",
  "my_laptop",
  "my-laptop",
  "100%",
  "back\\slash",
  "[a]",
  null,
];
const literalRows = names.map((questionName, index) =>
  makeEntry({
    requestTs: new Date(BASE_NOW - index * 1000).toISOString(),
    clientIp: `10.0.0.${index}`,
    questionName,
    clientName: names.at(-index - 1) ?? null,
  }),
);

oracleProperty({
  id: "literal-log-search",
  owns: [
    "src/server/logs/sql/base-provider.ts#BaseSqlLogProvider.getQueryLogs",
    "src/server/logs/csv/provider.ts#CsvLogProvider.getQueryLogs",
    "src/server/logs/victorialogs/provider.ts#VictoriaLogsProvider.getQueryLogs",
  ],
  law: {
    statement:
      "Search and client filters treat SQL wildcards, regular expressions and query syntax as literal text.",
    authority: LOG_AUTHORITY,
    limits: "One page of known names with distinct timestamps.",
  },
  histories: literalFilters.flatMap((text) => [
    { text, filter: "search" as const },
    { text, filter: "client" as const },
  ]),
  label: ({ filter, text }) => `${filter} ${text}`,
  model: ({ filter, text }) =>
    literalRows
      .filter((row) =>
        contains(filter === "client" ? row.clientName : row.questionName, text),
      )
      .map((row) => row.clientIp),
  driver: ({ filter, text }, observe) =>
    eachProvider(
      { rows: literalRows, now: BASE_NOW },
      observe,
      async (provider, record) => {
        const result = await provider.getQueryLogs({
          [filter]: text,
          offset: 0,
          limit: literalRows.length,
        });
        record("matches", {
          count: result.totalCount,
          ids: result.items.map((row) => row.clientIp),
        });
      },
    ),
  check: (_, trace, ids) => {
    const law = "literal-log-search";
    return (
      noError(trace, law) ??
      PROVIDER_NAMES.map((name) =>
        differs(`${name}:matches`, law, observed(trace, `${name}:matches`), {
          count: ids.length,
          ids,
        }),
      ).find(Boolean) ??
      pass
    );
  },
  calibrations: [
    {
      name: "matches every row",
      law: "literal-log-search",
      history: { enumerated: "search %" },
      corrupt: (trace) =>
        trace.map((item) => ({
          ...item,
          value: {
            count: literalRows.length,
            ids: literalRows.map((row) => row.clientIp),
          },
        })),
    },
  ],
});

oracleProperty({
  id: "mysql-filtered-counts",
  owns: [
    "src/server/logs/mysql/provider.ts#MySQLLogProvider.clientFilter",
    "src/server/logs/sql/base-provider.ts#BaseSqlLogProvider.getQueryLogCountSince",
  ],
  law: {
    statement:
      "Client filters keep every matching name in pages and charts. Pagination counts include timestamps at the cutoff and treat missing timestamps as the epoch.",
    authority:
      "Query log pagination and client search across retained MySQL history.",
    limits:
      "Distinct mobile clients and unrelated desktop queries. Epoch records are isolated by domain.",
  },
  histories: {
    arbitrary: fc.record({
      mobile: fc.oneof(
        fc.nat({ max: 20 }),
        fc.integer({ min: 998, max: 1010 }),
      ),
      desktop: fc.integer({ min: 1, max: 10 }),
      stamps: fc.array(fc.option(fc.integer({ min: -5, max: 5 })), {
        maxLength: 12,
      }),
    }),
    fixedSeeds: [1],
    runs: 8,
    bases: 1,
    fixed: [
      {
        name: "lookup overflow and null timestamp at the cutoff",
        history: { mobile: 1002, desktop: 1, stamps: [null, -1, 1] },
      },
    ],
    states: ["lookup overflow", "null at epoch"],
    constructed: [
      {
        name: "many matching clients",
        enters: ["lookup overflow"],
        build: (base) => ({ ...base, mobile: 1002 + (base.mobile % 9) }),
      },
      {
        name: "both sides of the epoch",
        enters: ["null at epoch"],
        build: (base) => ({
          ...base,
          stamps: [null, -1, 1, ...base.stamps.slice(0, 9)],
        }),
      },
    ],
  },
  reached: ({ mobile, stamps }) => [
    ...(mobile > 1001 ? ["lookup overflow"] : []),
    ...(stamps.includes(null) ? ["null at epoch"] : []),
  ],
  model: ({ mobile, stamps }) => ({
    count: mobile,
    latest: mobile ? `mobile-${mobile - 1}` : null,
    chart: mobile,
    since: [0, 1].map(
      (since) => stamps.filter((stamp) => (stamp ?? 0) >= since).length,
    ),
  }),
  driver: async ({ mobile, desktop, stamps }, observe) => {
    const rows = Array.from({ length: mobile + desktop }, (_, index) =>
      makeEntry({
        requestTs: new Date(BASE_NOW - mobile - desktop + index).toISOString(),
        clientName: index < mobile ? `mobile-${index}` : "desktop",
      }),
    );
    const epoch = stamps.map((stamp) =>
      makeEntry({
        requestTs: stamp === null ? null : new Date(stamp).toISOString(),
        questionName: "epoch.test",
      }),
    );
    const provider = await mysqlWithRows([...rows, ...epoch]);
    const clock = vi.spyOn(Date, "now").mockReturnValue(BASE_NOW);
    try {
      const filter = { client: "mobile" };
      const [page, chart, since] = await finishReads([
        provider.getQueryLogs({ ...filter, offset: 0, limit: 1 }),
        provider.getQueriesOverTime({ ...filter, range: "24h" }),
        finishReads(
          [0, 1].map((ms) =>
            provider.getQueryLogCountSince(
              { domain: "epoch.test" },
              new Date(ms),
            ),
          ),
        ),
      ]);
      observe("counts", {
        count: page.totalCount,
        latest: page.items[0]?.clientName ?? null,
        chart: chart.reduce((total, row) => total + row.total, 0),
        since,
      });
    } finally {
      clock.mockRestore();
    }
  },
  check: (_, trace, model) =>
    differs(
      "counts",
      "mysql-filtered-counts",
      observed(trace, "counts"),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "lost counts",
      law: "mysql-filtered-counts",
      history: { fixed: "lookup overflow and null timestamp at the cutoff" },
      corrupt: () => [],
    },
  ],
});
