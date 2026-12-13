import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";
import type { LogEntry, QueryLogFilters } from "~/server/logs/types";
import type { ArbitraryValue } from "~/test/oracles";
import { recordErrors } from "~/test/oracles";
import { DAY, expectedChart, HOUR, MINUTE } from "./chart-model";
import type { Failure } from "./coordinator-fixtures";
import { SOURCE_FAILURE, withCoordinator } from "./coordinator-fixtures";
import { matchesLogFilters } from "./filter-model";
import {
  groups,
  inRange,
  newestFirst,
  queryTypes,
  searchNames,
} from "./ranking-model";
import { makeEntry } from "./setup";

const now = new Date(2026, 8, 19, 12).getTime();

const SOURCE_IDS = ["a", "b", "c", "d"] as const;
type SourceId = (typeof SOURCE_IDS)[number];
const SOURCES: Record<SourceId, "sqlite" | "csv"> = {
  a: "sqlite",
  b: "csv",
  c: "sqlite",
  d: "csv",
};
const SERVER_IDS = [
  "dedicated",
  "tagged",
  "sharedH1",
  "sharedH2",
  "noLogs",
] as const;
type ServerId = (typeof SERVER_IDS)[number];
const SERVERS: Record<
  ServerId,
  { source: SourceId; hostname?: string } | undefined
> = {
  dedicated: { source: "a" },
  tagged: { source: "b", hostname: "h3" },
  sharedH1: { source: "c", hostname: "h1" },
  sharedH2: { source: "c", hostname: "h2" },
  noLogs: undefined,
};
const INVALID_SELECTION =
  "Error: Select configured servers before requesting logs.";

const AGES = {
  minute: MINUTE,
  hours: 3 * HOUR,
  days: 2 * DAY,
  week: 10 * DAY,
  month: 40 * DAY,
};

const row = fc.record({
  source: fc.constantFrom(...SOURCE_IDS),
  hostname: fc.constantFrom(null, "h1", "h2", "h3"),
  questionName: fc.constantFrom("A.test", "b.test", "c.test"),
  clientName: fc.constantFrom("Laptop", "phone", "tv"),
  questionType: fc.constantFrom("A", "AAAA", "HTTPS"),
  responseType: fc.constantFrom("RESOLVED", "BLOCKED", "CACHED"),
  age: fc.constantFrom("minute", "hours", "days", "week", "month"),
});
const failure = fc.oneof(
  { arbitrary: fc.constant<Failure>("none"), weight: 8 },
  { arbitrary: fc.constantFrom<Failure>("connect", "query"), weight: 1 },
);
const viewArbitrary = fc.record({
  selected: fc.subarray([...SERVER_IDS]),
  withUnconfigured: fc.oneof(
    { arbitrary: fc.constant(false), weight: 9 },
    { arbitrary: fc.constant(true), weight: 1 },
  ),
  range: fc.constantFrom("24h", "7d", "30d"),
  filter: fc.constantFrom("all", "blocked"),
  offset: fc.nat({ max: 4 }),
  limit: fc.integer({ min: 1, max: 5 }),
  query: fc.constantFrom("", "a", "B.T", "PHONE", "x"),
  countBy: fc.constantFrom(
    "none",
    "search",
    "domain",
    "client",
    "questionType",
  ),
  countText: fc.constantFrom("a", "B.TEST", "lap", "AAAA", "tv"),
});
const history = fc.record({
  rows: fc.array(row, { maxLength: 30 }),
  failures: fc.record({ a: failure, b: failure, c: failure, d: failure }),
  views: fc.array(viewArbitrary, { minLength: 1, maxLength: 3 }),
});
type History = ArbitraryValue<typeof history>;
type Row = History["rows"][number];
type View = History["views"][number];

function resolve({ rows, ...rest }: History) {
  return {
    ...rest,
    views: rest.views.map(
      ({ countBy, countText, withUnconfigured, ...fields }) => ({
        ...fields,
        ids: withUnconfigured
          ? [...fields.selected, "unconfigured"]
          : fields.selected,
        counted:
          countBy === "none"
            ? {}
            : ({ [countBy]: countText } satisfies QueryLogFilters),
      }),
    ),
    rows: rows.map(({ source, age, ...fields }, index) => ({
      source,
      entry: makeEntry({
        ...fields,
        clientIp: `10.0.0.${index}`,
        requestTs: new Date(now - AGES[age]).toISOString(),
      }),
    })),
  };
}
type Plan = ReturnType<typeof resolve>;
type PlanView = Plan["views"][number];

const ownersOf = (source: string) =>
  SERVER_IDS.filter((id) => SERVERS[id]?.source === source);

function owner(source: string, entry: LogEntry) {
  const owners = ownersOf(source);
  return owners.find((id) => {
    const hostname = SERVERS[id]?.hostname;
    return hostname === undefined
      ? owners.length === 1
      : hostname === entry.hostname;
  });
}

function readSources(selected: readonly string[]) {
  return SOURCE_IDS.filter((source) => {
    const owners = ownersOf(source);
    const [sole] = owners;
    const shared = owners.length > 1;
    const soleOwnerTagged =
      sole !== undefined && SERVERS[sole]?.hostname !== undefined;
    const soleOwnerSelected = sole !== undefined && selected.includes(sole);
    return shared || soleOwnerTagged || soleOwnerSelected;
  });
}

const failing = (plan: Plan, view: PlanView) =>
  readSources(view.selected).filter(
    (source) => plan.failures[source] !== "none",
  );

function visible(plan: Plan, view: PlanView) {
  const read = readSources(view.selected);
  return plan.rows.filter(({ source, entry }) => {
    const server = owner(source, entry);
    return (
      read.includes(source) &&
      plan.failures[source] === "none" &&
      (server === undefined || view.selected.includes(server))
    );
  });
}

const CALLS = [
  "count",
  "blocked",
  "chart",
  "domains",
  "domainPage",
  "clients",
  "clientPage",
  "search",
  "types",
  "rows",
] as const;

function expectedView(plan: Plan, view: PlanView) {
  if (view.ids.length === 0 || view.ids.includes("unconfigured")) {
    return { errors: CALLS.map(() => INVALID_SELECTION) };
  }
  const shown = visible(plan, view);
  const entries = shown.map(({ entry }) => entry);
  const recent = inRange(entries, view.range, now);
  const ranked =
    view.filter === "blocked"
      ? recent.filter((entry) => entry.responseType === "BLOCKED")
      : recent;
  const ranking = (field: "questionName" | "clientName") => {
    const items = groups(ranked, field);
    return {
      all: { items, totalCount: items.length },
      page: {
        items: items.slice(view.offset, view.offset + view.limit),
        totalCount: items.length,
      },
    };
  };
  const diagnostics = failing(plan, view).map((sourceId) => ({
    sourceId,
    message: SOURCE_FAILURE,
  }));
  return {
    count: entries.filter((entry) => matchesLogFilters(entry, view.counted))
      .length,
    blocked: entries.filter((entry) => entry.responseType === "BLOCKED").length,
    chart: readSources(view.selected).some(
      (source) => plan.failures[source] === "none",
    )
      ? expectedChart(entries, view.range, now)
      : [],
    domains: ranking("questionName"),
    clients: ranking("clientName"),
    search: searchNames(groups(recent, "questionName"), view.query, view.limit),
    types: queryTypes(recent),
    rows: shown
      .map(({ source, entry }) => [
        source,
        owner(source, entry) ?? null,
        entry.clientIp,
        entry.requestTs,
      ])
      .sort(),
    diagnostics: Object.fromEntries(CALLS.map((call) => [call, diagnostics])),
  };
}

const unknownRows = (base: Row): Row[] => [
  { ...base, source: "c", hostname: "h3", responseType: "BLOCKED" },
  { ...base, source: "c", hostname: null, responseType: "BLOCKED" },
  { ...base, source: "c", hostname: "h1" },
];

const BASE_VIEW: View = {
  selected: ["dedicated"],
  withUnconfigured: false,
  range: "7d",
  filter: "all",
  offset: 0,
  limit: 2,
  query: "",
  countBy: "none",
  countText: "a",
};
const HEALTHY = { a: "none", b: "none", c: "none", d: "none" } satisfies Record<
  SourceId,
  Failure
>;

oracleProperty({
  id: "dashboard-aggregations",
  owns: [
    "src/server/logs/coordinator.ts#count",
    "src/server/logs/coordinator.ts#queriesOverTime",
    "src/server/logs/coordinator.ts#topList",
    "src/server/logs/coordinator.ts#search",
    "src/server/logs/coordinator.ts#queryTypes",
    "src/server/logs/sources.ts#createLogSources",
  ],
  law: {
    statement:
      "For any selection of servers, the dashboard's query count, chart, top domains, top clients, suggestions, query types and log rows equal the same calculation over the selected servers' raw queries pooled together, plus queries that no configured server claims. A log source is read only when several servers share it, its one server tells its queries apart by hostname, or its one server is selected. Each query counts once, percentages use the pooled total, and each row names the server that claims it and shows its time in ISO 8601 UTC. A source that cannot be read is left out and reported once by every result that reads it, and with no readable source the chart has no buckets. A selection that is empty or names an unknown server is refused. Earlier views do not change later ones.",
    authority:
      "The combined dashboard for several servers, and blocky-ui.example.yml: records that cannot be matched to a server still appear as Unknown.",
    limits:
      "Names are present and no query is newer than the request. SQLite stands in for the SQL providers and a CSV log for the file providers. Row order is left to the merged pagination oracle.",
  },
  histories: {
    arbitrary: history,
    fixedSeeds: [1],
    runs: 25,
    bases: 2,
    fixed: [
      {
        name: "switching between servers that share a source",
        history: {
          rows: [
            {
              source: "c",
              hostname: "h1",
              questionName: "A.test",
              clientName: "Laptop",
              questionType: "A",
              responseType: "RESOLVED",
              age: "minute",
            },
            {
              source: "c",
              hostname: "h2",
              questionName: "b.test",
              clientName: "phone",
              questionType: "A",
              responseType: "RESOLVED",
              age: "minute",
            },
          ],
          failures: { a: "none", b: "none", c: "none", d: "none" },
          views: (["sharedH1", "sharedH2"] as const).map(
            (server): View => ({
              selected: [server],
              withUnconfigured: false,
              range: "24h",
              filter: "all",
              offset: 0,
              limit: 5,
              query: "",
              countBy: "none",
              countText: "a",
            }),
          ),
        },
      },
      {
        name: "unknown records when every owner of a shared source is unselected",
        history: {
          rows: [
            {
              source: "c",
              hostname: "h1",
              questionName: "A.test",
              clientName: "Laptop",
              questionType: "A",
              responseType: "RESOLVED",
              age: "minute",
            },
            {
              source: "c",
              hostname: null,
              questionName: "b.test",
              clientName: "phone",
              questionType: "AAAA",
              responseType: "BLOCKED",
              age: "hours",
            },
            {
              source: "a",
              hostname: "h1",
              questionName: "b.test",
              clientName: "tv",
              questionType: "A",
              responseType: "CACHED",
              age: "days",
            },
          ],
          failures: HEALTHY,
          views: [BASE_VIEW],
        },
      },
    ],
    states: [
      "unclaimed rows",
      "same name in several sources",
      "past last group",
      "unreadable source",
      "selection changes",
      "refused selection",
      "filtered count",
    ],
    constructed: [
      {
        name: "unclaimed rows",
        enters: ["unclaimed rows"],
        build: (base): History => ({
          ...base,
          failures: HEALTHY,
          rows: [
            ...unknownRows({
              source: "a",
              hostname: null,
              questionName: "A.test",
              clientName: "tv",
              questionType: "A",
              responseType: "RESOLVED",
              age: "minute",
            }),
            ...base.rows.slice(0, 27),
          ],
          views: [
            {
              ...(base.views[0] ?? BASE_VIEW),
              selected: ["dedicated", "sharedH2"],
              withUnconfigured: false,
              range: "30d",
            },
          ],
        }),
      },
      {
        name: "same name in several sources",
        enters: ["same name in several sources"],
        build: (base): History => ({
          ...base,
          failures: HEALTHY,
          rows: [
            ...SOURCE_IDS.map(
              (source): Row => ({
                source,
                hostname: source === "c" ? "h2" : null,
                questionName: "b.test",
                clientName: "phone",
                questionType: "HTTPS",
                responseType: "BLOCKED",
                age: "hours",
              }),
            ),
            ...base.rows.slice(0, 27),
          ],
          views: [
            {
              ...(base.views[0] ?? BASE_VIEW),
              selected: [...SERVER_IDS],
              withUnconfigured: false,
              range: "30d",
            },
          ],
        }),
      },
      {
        name: "past last group",
        enters: ["past last group"],
        build: (base): History => ({
          ...base,
          rows: base.rows.slice(0, 2),
          views: base.views.map((item) => ({
            ...item,
            withUnconfigured: false,
            selected: item.selected.length > 0 ? item.selected : ["dedicated"],
            offset: 4,
            limit: 1,
          })),
        }),
      },
      {
        name: "unreadable source",
        enters: ["unreadable source"],
        build: (base): History => ({
          ...base,
          failures: { a: "connect", b: "none", c: "query", d: "query" },
          views: base.views.map((item) => ({
            ...item,
            selected: ["dedicated", "sharedH1"],
            withUnconfigured: false,
          })),
        }),
      },
      {
        name: "selection changes",
        enters: ["selection changes"],
        build: (base): History => {
          const first = base.views[0] ?? BASE_VIEW;
          return {
            ...base,
            views: [
              {
                ...first,
                selected: ["dedicated", "tagged", "sharedH1"],
                withUnconfigured: false,
              },
              { ...first, selected: ["sharedH2"], withUnconfigured: false },
            ],
          };
        },
      },
      {
        name: "filtered count",
        enters: ["filtered count"],
        build: (base): History => ({
          ...base,
          failures: HEALTHY,
          rows: [
            ...(["Laptop", "phone"] as const).map(
              (clientName): Row => ({
                source: "a",
                hostname: null,
                questionName: "A.test",
                clientName,
                questionType: "A",
                responseType: "RESOLVED",
                age: "minute",
              }),
            ),
            ...base.rows.slice(0, 28),
          ],
          views: base.views.map((item) => ({
            ...item,
            selected: ["dedicated"],
            withUnconfigured: false,
            countBy: "client",
            countText: "lap",
          })),
        }),
      },
      {
        name: "refused selection",
        enters: ["refused selection"],
        build: (base): History => {
          const first = base.views[0] ?? BASE_VIEW;
          return {
            ...base,
            views: [
              { ...first, selected: [], withUnconfigured: false },
              { ...first, selected: ["tagged"], withUnconfigured: true },
              { ...first, selected: ["tagged"], withUnconfigured: false },
            ],
          };
        },
      },
    ],
  },
  resolve,
  reached: (plan) => {
    const states = new Set<string>();
    const selections = new Set<string>();
    for (const item of plan.views) {
      const expected = expectedView(plan, item);
      if ("errors" in expected) {
        states.add("refused selection");
        continue;
      }
      selections.add([...item.selected].sort().join());
      const shown = visible(plan, item);
      if (
        shown.some(({ source, entry }) => owner(source, entry) === undefined)
      ) {
        states.add("unclaimed rows");
      }
      const recent = new Set(
        inRange(
          shown.map(({ entry }) => entry),
          item.range,
          now,
        ),
      );
      const sourcesByName = Map.groupBy(
        shown.filter(({ entry }) => recent.has(entry)),
        ({ entry }) => entry.questionName,
      );
      if (
        [...sourcesByName.values()].some(
          (items) => new Set(items.map(({ source }) => source)).size > 1,
        )
      ) {
        states.add("same name in several sources");
      }
      if (item.offset >= expected.domains.all.totalCount) {
        states.add("past last group");
      }
      if (failing(plan, item).length > 0) {
        states.add("unreadable source");
      }
      if (
        Object.keys(item.counted).length > 0 &&
        expected.count > 0 &&
        expected.count < shown.length
      ) {
        states.add("filtered count");
      }
    }
    if (selections.size > 1) {
      states.add("selection changes");
    }
    return [...states];
  },
  model: (plan) => plan.views.map((item) => expectedView(plan, item)),
  driver: recordErrors(async (plan, observe) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      await withCoordinator(
        SOURCE_IDS.map((id) => ({
          id,
          kind: SOURCES[id],
          failure: plan.failures[id],
          entries: newestFirst(
            plan.rows
              .filter(({ source }) => source === id)
              .map(({ entry }) => entry),
          ),
        })),
        SERVERS,
        async (logs) => {
          for (const item of plan.views) {
            const { ids, range, filter } = item;
            const top = (
              type: "domains" | "clients",
              offset: number,
              limit: number,
            ) => logs.topList(ids, { type, range, filter, offset, limit });
            const pending = [
              logs.count(ids, item.counted),
              logs.count(ids, { responseType: "BLOCKED" }),
              logs.queriesOverTime(ids, { range }),
              top("domains", 0, 100),
              top("domains", item.offset, item.limit),
              top("clients", 0, 100),
              top("clients", item.offset, item.limit),
              logs.search(ids, {
                type: "domains",
                range,
                query: item.query,
                limit: item.limit,
              }),
              logs.queryTypes(ids, range),
              logs.rows(ids, { offset: 0, limit: 100 }),
            ] as const;
            // biome-ignore lint/performance/noAwaitInLoops: Each view reads the coordinator after the previous one, as the dashboard does when the selection changes.
            const settled = await Promise.allSettled(pending);
            if (settled.some(({ status }) => status === "rejected")) {
              observe("view", {
                errors: settled.map((result) =>
                  result.status === "rejected" ? String(result.reason) : null,
                ),
              });
              continue;
            }
            const results = await Promise.all(pending);
            const [
              count,
              blocked,
              chart,
              domains,
              domainPage,
              clients,
              clientPage,
              search,
              types,
              rows,
            ] = results;
            const calls = {
              count,
              blocked,
              chart,
              domains,
              domainPage,
              clients,
              clientPage,
              search,
              types,
              rows,
            };
            const ranking = (all: typeof domains, page: typeof domains) => ({
              all: { items: all.items, totalCount: all.totalCount },
              page: { items: page.items, totalCount: page.totalCount },
            });
            observe("view", {
              count: count.totalCount,
              blocked: blocked.totalCount,
              chart: chart.items,
              domains: ranking(domains, domainPage),
              clients: ranking(clients, clientPage),
              search: search.items,
              types: types.items,
              rows: rows.items
                .map(({ sourceId, serverId, clientIp, requestTs }) => [
                  sourceId,
                  serverId,
                  clientIp,
                  requestTs,
                ])
                .sort(),
              diagnostics: Object.fromEntries(
                Object.entries(calls).map(([call, { diagnostics }]) => [
                  call,
                  diagnostics.toSorted((a, b) =>
                    a.sourceId.localeCompare(b.sourceId),
                  ),
                ]),
              ),
            });
          }
        },
      );
    } finally {
      clock.mockRestore();
    }
  }),
  check: (_, trace, model) =>
    differs(
      "view",
      "dashboard-aggregations",
      trace.map((item) => item.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "unclaimed rows dropped",
      law: "dashboard-aggregations",
      history: {
        fixed:
          "unknown records when every owner of a shared source is unselected",
      },
      corrupt: (trace, plan) => {
        const claimed = {
          ...plan,
          rows: plan.rows.filter(
            ({ source, entry }) => owner(source, entry) !== undefined,
          ),
        };
        return trace.map((item, index) => {
          const target = plan.views[index];
          return target
            ? { ...item, value: expectedView(claimed, target) }
            : item;
        });
      },
    },
    {
      name: "first selection's results reused",
      law: "dashboard-aggregations",
      history: { constructed: "selection changes" },
      corrupt: (trace) =>
        trace.map((item) => ({ ...item, value: trace[0]?.value })),
    },
  ],
});
