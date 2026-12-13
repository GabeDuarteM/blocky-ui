import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";
import {
  aggregateStatistics,
  aggregateStatisticsTraffic,
} from "~/lib/aggregate-statistics";
import { createBlockyServers } from "~/server/blocky/servers";
import { readServerStatistics } from "~/server/blocky/statistics";
import { parseConfiguration } from "~/server/config/schema";
import type { ArbitraryValue } from "~/test/oracles";
import { recordErrors } from "~/test/oracles";

const HOUR = 3_600_000;
const FIRST_HOUR = Date.UTC(2026, 8, 13, 8);
const HOURS = 6;
const OUTCOMES = [
  "CACHED",
  "RESOLVED",
  "BLOCKED",
  "CONDITIONAL",
  "dropped",
  "error",
] as const;
const ZONES = ["Z", "+02:00", "-05:30"];
const DOMAINS = ["a.test", "b.test", "c.test"];
const CLIENTS = ["laptop", "phone"];
const LISTS = ["ads", "malware"];

const listSizes = fc.dictionary(
  fc.constantFrom(...LISTS),
  fc.nat({ max: 5000 }),
);
const server = fc.record({
  online: fc.boolean(),
  queries: fc.array(
    fc.record({
      outcome: fc.constantFrom(...OUTCOMES),
      hour: fc.nat({ max: HOURS - 1 }),
      durationMs: fc.nat({ max: 250 }),
      domain: fc.constantFrom(...DOMAINS),
      client: fc.constantFrom(...CLIENTS),
    }),
    { maxLength: 20 },
  ),
  quietHours: fc.boolean(),
  zone: fc.nat({ max: ZONES.length - 1 }),
  cacheEntries: fc.nat({ max: 1000 }),
  denylist: listSizes,
  allowlist: listSizes,
});
const history = fc.oneof(
  { arbitrary: fc.array(server, { minLength: 1, maxLength: 4 }), weight: 9 },
  { arbitrary: fc.array(server, { maxLength: 0 }), weight: 1 },
);
type History = ArbitraryValue<typeof history>;
type Server = History[number];
type Query = Server["queries"][number];

const answered = (query: Query) =>
  query.outcome !== "dropped" && query.outcome !== "error";
const count = (queries: Query[], outcome: Query["outcome"]) =>
  queries.filter((query) => query.outcome === outcome).length;
const sum = (values: number[]) => values.reduce((total, n) => total + n, 0);
const meanDuration = (queries: Query[]) =>
  queries.length
    ? sum(queries.map((query) => query.durationMs)) / queries.length
    : 0;
const utcHour = (hour: number) =>
  new Date(FIRST_HOUR + hour * HOUR).toISOString();

function hourKey(hour: number, zone: string) {
  const offset =
    zone === "Z"
      ? 0
      : (zone.startsWith("-") ? -1 : 1) *
        (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4))) *
        60_000;
  const local = new Date(FIRST_HOUR + hour * HOUR + offset).toISOString();
  return `${local.slice(0, 19)}${zone}`;
}

function reportedHours({ queries, quietHours }: Server) {
  return Array.from({ length: HOURS }, (_, hour) => hour).filter(
    (hour) => quietHours || queries.some((query) => query.hour === hour),
  );
}

function hourly(queries: Query[], hour: number) {
  const inHour = queries.filter((query) => query.hour === hour);
  return { total: inHour.length, blocked: count(inHour, "BLOCKED") };
}

function ranked(queries: Query[], name: (query: Query) => string) {
  return [...Map.groupBy(queries, name)]
    .map(([key, items]) => ({ name: key, count: items.length }))
    .toSorted((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

const forwardedCount = (queries: Query[]) =>
  count(queries, "RESOLVED") + count(queries, "CONDITIONAL");
const reportedAverage = (queries: Query[]) =>
  Math.trunc(meanDuration(queries.filter(answered)));

function blockyStatistics(item: Server) {
  const { queries } = item;
  const replies = queries.filter(answered);
  const cached = count(queries, "CACHED");
  const forwarded = forwardedCount(queries);
  return {
    perHour: reportedHours(item).map((hour) => {
      const { total, blocked } = hourly(queries, hour);
      return {
        hour: hourKey(hour, ZONES[item.zone] ?? "Z"),
        queries: total,
        blocked,
      };
    }),
    byResponseType: Object.fromEntries(
      OUTCOMES.filter((outcome) =>
        replies.some((q) => q.outcome === outcome),
      ).map((outcome) => [outcome, count(replies, outcome)]),
    ),
    summary: {
      queries: queries.length,
      cached,
      forwarded,
      blocked: count(queries, "BLOCKED"),
      dropped: count(queries, "dropped"),
      errors: count(queries, "error"),
      avgResponseMs: reportedAverage(queries),
      cacheHitRate: cached + forwarded ? cached / (cached + forwarded) : 0,
    },
    topDomains: ranked(queries, (query) => query.domain),
    topBlockedDomains: ranked(
      queries.filter((query) => query.outcome === "BLOCKED"),
      (query) => query.domain,
    ),
    topClients: ranked(queries, (query) => query.client),
    lists: { denylist: item.denylist, allowlist: item.allowlist },
    cache: { entries: item.cacheEntries },
  };
}

function serverSnapshot(item: Server) {
  const { queries } = item;
  const reported = blockyStatistics(item);
  const cached = count(queries, "CACHED");
  const lookups = cached + forwardedCount(queries);
  const blocked = count(queries, "BLOCKED");
  return {
    queriesOverTime: reportedHours(item).map((hour) => ({
      time: utcHour(hour),
      ...hourly(queries, hour),
    })),
    overview: {
      totalQueries: queries.length,
      blocked,
      dropped: count(queries, "dropped"),
      errors: count(queries, "error"),
      blockedPercentage: queries.length ? (blocked / queries.length) * 100 : 0,
      cacheHitRate: lookups ? (cached / lookups) * 100 : 0,
      listedDomains: sum(Object.values(item.denylist)),
      avgResponseMs: reportedAverage(queries),
      cacheEntries: item.cacheEntries,
      denylistGroups: Object.keys(item.denylist).length,
      allowlistDomains: sum(Object.values(item.allowlist)),
    },
    topLists: {
      domains: reported.topDomains,
      blockedDomains: reported.topBlockedDomains,
      clients: reported.topClients,
    },
    summary: reported.summary,
    answered: queries.filter(answered).length,
  };
}

function combined(servers: History) {
  const online = servers.filter((item) => item.online);
  if (online.length === 0) {
    return { overview: null, traffic: null };
  }
  const queries = online.flatMap((item) => item.queries);
  const answeredCount = queries.filter(answered).length;
  const reportedTime = sum(
    online.map(
      (item) =>
        reportedAverage(item.queries) * item.queries.filter(answered).length,
    ),
  );
  const cached = count(queries, "CACHED");
  const lookups = cached + forwardedCount(queries);
  const blocked = count(queries, "BLOCKED");
  const reported = online.flatMap(reportedHours);
  const first = Math.min(...reported);
  const last = Math.max(...reported);
  return {
    overview: {
      totalQueries: queries.length,
      blocked,
      dropped: count(queries, "dropped"),
      errors: count(queries, "error"),
      blockedPercentage: queries.length ? (blocked / queries.length) * 100 : 0,
      cacheHitRate: lookups ? (cached / lookups) * 100 : 0,
      avgResponseMs: answeredCount
        ? Math.round(reportedTime / answeredCount)
        : 0,
      cacheEntries: sum(online.map((item) => item.cacheEntries)),
    },
    traffic: reported.length
      ? Array.from({ length: last - first + 1 }, (_, index) => ({
          time: utcHour(first + index),
          ...hourly(queries, first + index),
        }))
      : [],
  };
}

function expected(servers: History) {
  return {
    servers: servers.map((item) => (item.online ? serverSnapshot(item) : null)),
    combined: combined(servers),
  };
}

async function readAll(servers: History) {
  if (servers.length === 0) {
    return [];
  }
  const ids = servers.map((_, index) => `s${index}`);
  const configuration = parseConfiguration({
    servers: Object.fromEntries(
      ids.map((id) => [id, { url: `http://${id}.test` }]),
    ),
    logSources: {},
  });
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const index = ids.findIndex(
      (id) => request.url === `http://${id}.test/api/stats`,
    );
    const item = servers[index];
    return item?.online
      ? Promise.resolve(Response.json(blockyStatistics(item)))
      : Promise.reject(new TypeError("fetch failed"));
  });
  try {
    return await createBlockyServers(configuration).run(
      ids,
      readServerStatistics,
    );
  } finally {
    vi.unstubAllGlobals();
  }
}

const quiet: Server = {
  online: true,
  queries: [
    {
      outcome: "BLOCKED",
      hour: 1,
      durationMs: 4,
      domain: "a.test",
      client: "laptop",
    },
  ],
  quietHours: false,
  zone: 1,
  cacheEntries: 10,
  denylist: {},
  allowlist: {},
};

const timedQuery = (durationMs: number): Query => ({
  outcome: "CACHED",
  hour: 0,
  durationMs,
  domain: "a.test",
  client: "laptop",
});

oracleProperty({
  id: "server-statistics",
  owns: [
    "src/lib/aggregate-statistics.ts#aggregateStatistics",
    "src/lib/aggregate-statistics.ts#aggregateStatisticsTraffic",
    "src/server/blocky/statistics.ts#readServerStatistics",
  ],
  law: {
    statement:
      "Each reachable server's own statistics equal the same figures computed over its queries alone, with hourly traffic in UTC, oldest hour first, and its top lists, list sizes and cache size as Blocky reports them. The statistics overview for several servers equals the same figures computed over all reachable servers' queries pooled together: totals add up, rates and the average response time are weighted by the queries they describe, and hourly traffic adds each hour and fills quiet hours between the first and last reported hour. Unreachable servers are left out, and with no server or none reachable there are no statistics. Computing the overview leaves each server's statistics unchanged, and computing it again gives the same figures.",
    authority:
      "The single-server and combined dashboard overviews and traffic charts, and Blocky v0.35's /api/stats collector (stats/collector.go): hours oldest first, conditional answers counted as forwarded, and the average response time over answered queries truncated to whole milliseconds.",
    limits:
      "Hours are whole UTC hours within one day, and each server lists them oldest first, as Blocky v0.33 to v0.35 sort them. A cached, resolved or conditional query is a cache lookup. The combined average weights each server's reported whole-millisecond average, as raw durations never leave Blocky.",
  },
  histories: {
    arbitrary: history,
    fixedSeeds: [1],
    runs: 50,
    bases: 2,
    fixed: [
      {
        name: "cache rate and latency weighted by each server's traffic",
        history: [
          {
            online: true,
            queries: [
              ...Array.from({ length: 9 }, () => ({
                outcome: "CACHED" as const,
                hour: 0,
                durationMs: 10,
                domain: "a.test",
                client: "laptop",
              })),
              {
                outcome: "RESOLVED",
                hour: 2,
                durationMs: 10,
                domain: "b.test",
                client: "phone",
              },
            ],
            quietHours: false,
            zone: 0,
            cacheEntries: 100,
            denylist: { ads: 1200, malware: 300 },
            allowlist: { ads: 25 },
          },
          {
            online: true,
            queries: [
              {
                outcome: "CACHED",
                hour: 1,
                durationMs: 100,
                domain: "b.test",
                client: "phone",
              },
              {
                outcome: "RESOLVED",
                hour: 1,
                durationMs: 100,
                domain: "c.test",
                client: "phone",
              },
              {
                outcome: "error",
                hour: 1,
                durationMs: 0,
                domain: "c.test",
                client: "laptop",
              },
            ],
            quietHours: false,
            zone: 1,
            cacheEntries: 100,
            denylist: {},
            allowlist: {},
          },
          { ...quiet, online: false },
        ],
      },
      {
        name: "pooled average on a half millisecond",
        history: [
          { ...quiet, zone: 0, queries: [timedQuery(5)] },
          { ...quiet, zone: 0, queries: [timedQuery(6)] },
          { ...quiet, online: false, queries: [] },
        ],
      },
    ],
    states: [
      "quiet hour filled",
      "restarted server",
      "all offline",
      "no servers",
    ],
    constructed: [
      {
        name: "quiet hour between servers",
        enters: ["quiet hour filled"],
        build: (base): History => [
          quiet,
          {
            ...quiet,
            queries: [
              {
                outcome: "RESOLVED",
                hour: 4,
                durationMs: 9,
                domain: "b.test",
                client: "phone",
              },
            ],
            zone: 2,
          },
          ...base.slice(0, 2).map((item) => ({ ...item, online: false })),
        ],
      },
      {
        name: "restarted server",
        enters: ["restarted server"],
        build: (base): History => [
          { ...quiet, queries: [], quietHours: false },
          ...base.slice(0, 3).map((item) => ({ ...item, online: false })),
        ],
      },
      {
        name: "all offline",
        enters: ["all offline"],
        build: (base): History =>
          [quiet, ...base.slice(0, 3)].map((item) => ({
            ...item,
            online: false,
          })),
      },
      { name: "no servers", enters: ["no servers"], build: (): History => [] },
    ],
  },
  reached: (servers, _trace, model) => {
    const states: string[] = [];
    const traffic = model.combined.traffic ?? [];
    const online = servers.filter((item) => item.online);
    const reported = new Set(
      online.flatMap(({ queries, quietHours }) =>
        quietHours ? [] : queries.map((query) => query.hour),
      ),
    );
    if (
      online.every((item) => !item.quietHours) &&
      traffic.length > reported.size
    ) {
      states.push("quiet hour filled");
    }
    if (online.length > 0 && traffic.length === 0) {
      states.push("restarted server");
    }
    if (servers.length === 0) {
      states.push("no servers");
    } else if (online.length === 0) {
      states.push("all offline");
    }
    return states;
  },
  model: expected,
  driver: recordErrors(async (servers, observe) => {
    const results = await readAll(servers);
    const overview = () => ({
      overview: aggregateStatistics(results),
      traffic: aggregateStatisticsTraffic(results),
    });
    observe("overview", overview());
    observe("overview again", overview());
    observe(
      "servers",
      results.map((result) => (result.success ? result.data : null)),
    );
  }),
  check: (_, trace, model) =>
    differs(
      "statistics",
      "server-statistics",
      trace.map((item) => item.value),
      [model.combined, model.combined, model.servers],
    ) ?? pass,
  calibrations: [
    {
      name: "unweighted average latency",
      law: "server-statistics",
      history: {
        fixed: "cache rate and latency weighted by each server's traffic",
      },
      corrupt: (trace, servers) => {
        const { overview } = combined(servers);
        return trace.map((item) =>
          item.checkpoint === "overview" && overview
            ? {
                ...item,
                value: {
                  ...combined(servers),
                  overview: { ...overview, avgResponseMs: 55 },
                },
              }
            : item,
        );
      },
    },
    {
      name: "hours left in the server's zone",
      law: "server-statistics",
      history: {
        fixed: "cache rate and latency weighted by each server's traffic",
      },
      corrupt: (trace, servers) =>
        trace.map((item) =>
          item.checkpoint === "servers"
            ? {
                ...item,
                value: servers.map((plan) =>
                  plan.online
                    ? {
                        ...serverSnapshot(plan),
                        queriesOverTime: blockyStatistics(plan).perHour.map(
                          ({ hour, queries, blocked }) => ({
                            time: hour,
                            total: queries,
                            blocked,
                          }),
                        ),
                      }
                    : null,
                ),
              }
            : item,
        ),
    },
  ],
});
