import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import type { LogProvider } from "~/server/logs/types";
import { MINUTE, RANGE_NAMES, RANGES } from "./chart-model";
import type { ArbitraryValue } from "./log-histories";
import {
  BEFORE_MIDNIGHT,
  eachProvider,
  finishReads,
  noError,
  observed,
  PROVIDER_NAMES,
} from "./oracle-providers";
import { groups } from "./ranking-model";
import { makeEntry } from "./setup";

const history = fc.record({
  range: fc.constantFrom(...RANGE_NAMES),
  filter: fc.constantFrom("blocked", "all"),
  offset: fc.nat({ max: 5 }),
  limit: fc.integer({ min: 1, max: 4 }),
  excludedHostnames: fc.subarray(["h1", "h2"]),
  rows: fc.array(
    fc.record({
      age: fc.constantFrom("recent", "start", "older", "future"),
      hostname: fc.constantFrom(null, "h1", "h2"),
      questionName: fc.constantFrom(
        null,
        "A.test",
        "b.test",
        "c.test",
        "__null__",
      ),
      clientName: fc.constantFrom(
        null,
        "Desktop",
        "Phone",
        "tablet",
        "__null__",
      ),
      questionType: fc.constantFrom("A", "AAAA", "CNAME", "HTTPS"),
      responseType: fc.constantFrom("RESOLVED", "BLOCKED", "CACHED"),
    }),
    { maxLength: 24 },
  ),
});
type History = ArbitraryValue<typeof history>;

function resolve({ range, rows, ...options }: History) {
  const ageMs = {
    future: -7 * MINUTE,
    recent: 1,
    start: RANGES[range].length,
    older: RANGES[range].length + 1,
  };
  return {
    now: BEFORE_MIDNIGHT,
    range,
    ...options,
    rows: rows.map(({ age, ...fields }, index) =>
      makeEntry({
        ...fields,
        clientIp: `10.0.0.${index}`,
        requestTs: new Date(BEFORE_MIDNIGHT - ageMs[age]).toISOString(),
      }),
    ),
  };
}

function expected(plan: ReturnType<typeof resolve>) {
  const recent = plan.rows.filter(
    (row) =>
      Date.parse(row.requestTs ?? "") >= plan.now - RANGES[plan.range].length &&
      (row.hostname === null || !plan.excludedHostnames.includes(row.hostname)),
  );
  const ranked =
    plan.filter === "blocked"
      ? recent.filter((row) => row.responseType === "BLOCKED")
      : recent;
  const domains = groups(ranked, "questionName");
  const clients = groups(ranked, "clientName");
  return {
    domains: orderedRanking(domains, domains.length),
    clients: orderedRanking(clients, clients.length),
    types: groups(recent, "questionType").map(
      ({ name, count, percentage }) => ({ type: name, count, percentage }),
    ),
  };
}

const example: History["rows"][number] = {
  age: "start",
  hostname: null,
  questionName: "A.test",
  clientName: "Phone",
  questionType: "A",
  responseType: "BLOCKED",
};
const mixed: History = {
  range: "24h",
  offset: 1,
  limit: 2,
  filter: "all",
  excludedHostnames: ["h1"],
  rows: [
    example,
    { ...example, age: "recent", responseType: "CACHED", questionType: "AAAA" },
    { ...example, questionName: null, clientName: null, questionType: "CNAME" },
    { ...example, questionName: "__null__", clientName: "__null__" },
    {
      ...example,
      questionName: "b.test",
      clientName: "tablet",
      responseType: "RESOLVED",
    },
    { ...example, hostname: "h1" },
    { ...example, age: "older" },
  ],
};

function withMixedRows(base: History): History {
  return {
    ...base,
    filter: "all",
    rows: [...mixed.rows, ...base.rows.slice(0, 17)],
  };
}

type Ranking =
  | Awaited<ReturnType<LogProvider["getTopDomains"]>>
  | Awaited<ReturnType<LogProvider["getTopClients"]>>;

// Backends sort nulls and leading underscores differently within a tie.
function orderedRanking(items: ReturnType<typeof groups>, totalCount: number) {
  return {
    totalCount,
    counts: items.map((item) => item.count),
    items: items.filter(
      (item) => item.name !== "unknown" && item.name !== "__null__",
    ),
    unknown: items.find((item) => item.name === "unknown"),
    literalNull: items.find((item) => item.name === "__null__"),
  };
}

function ranking(result: Ranking) {
  const items = result.items.map((item) =>
    "domain" in item
      ? {
          name: item.domain,
          count: item.count,
          blocked: item.blocked,
          percentage: item.percentage,
        }
      : {
          name: item.client,
          count: item.total,
          blocked: item.blocked,
          percentage: item.percentage,
        },
  );
  return orderedRanking(items, result.totalCount);
}

oracleProperty({
  id: "log-rankings",
  owns: [
    "src/server/logs/mysql/provider.ts#MySQLLogProvider.getClientRankingIndexHints",
    "src/server/logs/sqlite/provider.ts#SQLiteLogProvider.getTextSortExpression",
    "src/server/logs/mysql/provider.ts#MySQLLogProvider.hostnameExpression",
    "src/server/logs/postgres/provider.ts#PostgreSQLLogProvider.formatDateTimeForFilter",
    "src/server/logs/sql/base-provider.ts#BaseSqlLogProvider.getTopDomains",
    "src/server/logs/sql/base-provider.ts#BaseSqlLogProvider.getTopClients",
    "src/server/logs/sql/base-provider.ts#BaseSqlLogProvider.getQueryTypesBreakdown",
    "src/server/logs/csv/provider.ts#CsvLogProvider.getTopDomains",
    "src/server/logs/csv/provider.ts#CsvLogProvider.getTopClients",
    "src/server/logs/csv/provider.ts#CsvLogProvider.getQueryTypesBreakdown",
    "src/server/logs/victorialogs/provider.ts#VictoriaLogsProvider.getTopDomains",
    "src/server/logs/victorialogs/provider.ts#VictoriaLogsProvider.getTopClients",
    "src/server/logs/victorialogs/provider.ts#VictoriaLogsProvider.getQueryTypesBreakdown",
  ],
  law: {
    statement:
      "Rank domains, clients and query types by frequency within the scoped range. Each percentage uses the full matching population, including only blocked queries for blocked rankings. Pages preserve order and total group count.",
    authority:
      "The dashboard log provider contract for top domains, top clients and query type breakdowns.",
    limits:
      "ASCII group names distinct after case folding and positive page sizes. Missing names and leading underscores may sort differently within a tie.",
  },
  histories: {
    arbitrary: history,
    runs: 30,
    fixedSeeds: [1],
    bases: 2,
    states: ["mixed responses", "blocked only", "past last page"],
    fixed: [
      {
        name: "blocked and cached queries in the next day's log",
        history: {
          ...mixed,
          offset: 0,
          rows: [
            example,
            { ...example, age: "future", questionType: "AAAA" },
            { ...example, age: "future", responseType: "CACHED" },
          ],
        },
      },
      { name: "missing and literal null groups", history: mixed },
      {
        name: "empty page after four groups",
        history: { ...mixed, offset: 4 },
      },
      {
        name: "blocked rankings",
        history: { ...mixed, filter: "blocked", offset: 0 },
      },
    ],
    constructed: [
      { name: "mixed", enters: ["mixed responses"], build: withMixedRows },
      {
        name: "blocked",
        enters: ["blocked only"],
        build: (base) => ({
          ...withMixedRows(base),
          filter: "blocked",
          offset: 0,
        }),
      },
      {
        name: "past last page",
        enters: ["past last page"],
        build: (base) => ({ ...withMixedRows(base), offset: 5 }),
      },
    ],
  },
  resolve,
  model: expected,
  reached: (plan, _trace, model) => {
    const states: string[] = [];
    if (
      model.domains.items.some(
        (item) => item.blocked > 0 && item.blocked < item.count,
      )
    ) {
      states.push("mixed responses");
    }
    if (plan.filter === "blocked" && model.domains.totalCount > 0) {
      states.push("blocked only");
    }
    if (
      plan.offset >= model.domains.totalCount &&
      model.domains.totalCount > 0
    ) {
      states.push("past last page");
    }
    return states;
  },
  driver: (plan, observe) =>
    eachProvider(plan, observe, async (provider, record) => {
      const { range, excludedHostnames, filter, offset, limit } = plan;
      const all = { range, excludedHostnames, filter, offset: 0 };
      const page = { ...all, offset, limit };
      const [domains, clients, types, domainPage, clientPage] =
        await finishReads([
          provider.getTopDomains(all),
          provider.getTopClients(all),
          provider.getQueryTypesBreakdown(range, { excludedHostnames }),
          provider.getTopDomains(page),
          provider.getTopClients(page),
        ]);
      record("types", types);
      for (const [key, full, part] of [
        ["domains", domains, domainPage],
        ["clients", clients, clientPage],
      ] as const) {
        record(key, ranking(full));
        record(`${key}Page`, part);
        record(`${key}Slice`, {
          totalCount: full.totalCount,
          items: full.items.slice(offset, offset + limit),
        });
      }
    }),
  check: (_plan, trace, model) => {
    const failure = noError(trace, "log-rankings");
    if (failure) {
      return failure;
    }
    for (const name of PROVIDER_NAMES) {
      for (const field of ["domains", "clients", "types"] as const) {
        const key = `${name}:${field}`;
        const verdict =
          differs(key, "log-rankings", observed(trace, key), model[field]) ??
          (field === "types"
            ? undefined
            : differs(
                `${key}Page`,
                "log-rankings",
                observed(trace, `${key}Page`),
                observed(trace, `${key}Slice`),
              ));
        if (verdict) {
          return verdict;
        }
      }
    }
    return pass;
  },
  calibrations: ["domains", "clients", "types", "domainsPage"].map((field) => ({
    name: `missing ${field}`,
    law: "log-rankings",
    history: { constructed: "mixed" },
    corrupt: (trace) =>
      trace.map((item) =>
        item.checkpoint === `csv:${field}` ? { ...item, value: [] } : item,
      ),
  })),
});
