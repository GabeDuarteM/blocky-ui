import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { parseConfiguration } from "~/server/config/schema";
import { createLogCoordinator } from "~/server/logs/coordinator";
import {
  BASE_NOW,
  eachProvider,
  finishReads,
  noError,
  observed,
  PROVIDER_NAMES,
} from "./oracle-providers";
import { groups } from "./ranking-model";
import { makeEntry } from "./setup";

const configuration = parseConfiguration({
  servers: { test: { url: "http://test", logs: { source: "test" } } },
  logSources: { test: { type: "csv", target: "test" } },
});

const name = fc.constantFrom(
  null,
  "unknown",
  "Google.com",
  "other.test",
  "Laptop",
  "phone",
);
const row = fc.record({
  questionName: name,
  clientName: name,
  blocked: fc.boolean(),
  secondsAgo: fc.nat({ max: 20 }),
});
const collision = ([null, "unknown", "unknown"] as const).map((value) => ({
  questionName: value,
  clientName: value,
  blocked: value === null,
  secondsAgo: 1,
}));
const searchRows = (["Google.com", "Google.com", "other.test"] as const).map(
  (questionName, index) =>
    ({
      questionName,
      clientName: index === 0 ? "phone" : "Laptop",
      blocked: false,
      secondsAgo: index,
    }) as const,
);

oracleProperty({
  id: "dashboard-rankings",
  owns: [
    "src/server/logs/coordinator.ts#rank",
    "src/server/logs/victorialogs/provider.ts#VictoriaLogsProvider.getTopClients",
    "src/server/logs/victorialogs/provider.ts#VictoriaLogsProvider.getTopDomains",
  ],
  law: {
    statement:
      "The dashboard counts each matching query once under its displayed name. Blocked rankings count only blocked queries. Searches preserve rank and match name fragments regardless of case, before and after the top list loads.",
    authority: "Dashboard top lists and log suggestions.",
    limits: "One source per request, recent rows.",
  },
  histories: {
    arbitrary: fc.record({
      rows: fc.array(row, { maxLength: 20 }),
      query: fc.constantFrom("GOOGLE.COM", "LAP", "missing", "unknown", "o"),
      limit: fc.integer({ min: 1, max: 5 }),
      range: fc.constantFrom("24h", "30d"),
    }),
    fixedSeeds: [1],
    runs: 12,
    bases: 2,
    fixed: [
      {
        name: "one blocked request with a missing name",
        history: { rows: collision, range: "24h", query: "unknown", limit: 1 },
      },
      {
        name: "mixed-case domain suggestions on a cold cache",
        history: {
          rows: searchRows,
          range: "30d",
          query: "GOOGLE.COM",
          limit: 1,
        },
      },
      {
        name: "mixed-case client suggestions on a cold cache",
        history: { rows: searchRows, range: "30d", query: "LAP", limit: 1 },
      },
    ],
    states: ["merged display names"],
    constructed: [
      {
        name: "missing and literal unknown",
        enters: ["merged display names"],
        build: (base) => ({
          ...base,
          rows: [...collision, ...base.rows.slice(0, 17)],
        }),
      },
    ],
  },
  resolve: ({ rows, ...rest }) => ({
    ...rest,
    now: BASE_NOW,
    rows: rows.map(({ blocked, secondsAgo, ...fields }) =>
      makeEntry({
        ...fields,
        requestTs: new Date(BASE_NOW - secondsAgo * 1000).toISOString(),
        responseType: blocked ? "BLOCKED" : "RESOLVED",
      }),
    ),
  }),
  reached: ({ rows }) =>
    rows.some((r) => r.clientName === null) &&
    rows.some((r) => r.clientName === "unknown")
      ? ["merged display names"]
      : [],
  model: ({ rows, query, limit }) => {
    const blockedRows = rows.filter(
      (entry) => entry.responseType === "BLOCKED",
    );
    function ranking(field: "questionName" | "clientName") {
      const items = groups(rows, field);
      const blocked = groups(blockedRows, field);
      const search = {
        items: items
          .filter((item) =>
            item.name.toLowerCase().includes(query.toLowerCase()),
          )
          .slice(0, limit),
        diagnostics: [],
      };
      return {
        full: { items, totalCount: items.length, diagnostics: [] },
        blocked: {
          items: blocked,
          totalCount: blocked.length,
          diagnostics: [],
        },
        cold: search,
        warm: search,
        missing: { items: [], diagnostics: [] },
      };
    }
    return { domains: ranking("questionName"), clients: ranking("clientName") };
  },
  driver: (plan, observe) =>
    eachProvider(plan, observe, async (provider, record) => {
      const logs = createLogCoordinator(configuration, () =>
        Promise.resolve(provider),
      );
      async function read(type: "domains" | "clients") {
        const options = { type, range: plan.range };
        const top = (filter: "all" | "blocked") =>
          logs.topList(["test"], { ...options, filter, offset: 0, limit: 10 });
        const suggestions = () =>
          logs.search(["test"], {
            ...options,
            query: plan.query,
            limit: plan.limit,
          });
        const cold = await suggestions();
        const full = await top("all");
        const blocked = await top("blocked");
        const warm = await suggestions();
        const missing = await logs.search(["test"], {
          ...options,
          query: "missing",
          limit: 1,
        });
        return { full, blocked, cold, warm, missing };
      }
      const [domains, clients] = await finishReads([
        read("domains"),
        read("clients"),
      ]);
      record("domains", domains);
      record("clients", clients);
    }),
  check: (_, trace, model) => {
    const law = "dashboard-rankings";
    const error = noError(trace, law);
    if (error) {
      return error;
    }
    for (const provider of PROVIDER_NAMES) {
      for (const field of ["domains", "clients"] as const) {
        const key = `${provider}:${field}`;
        const failure = differs(key, law, observed(trace, key), model[field]);
        if (failure) {
          return failure;
        }
      }
    }
    return pass;
  },
  calibrations: [
    {
      name: "dropped ranking",
      law: "dashboard-rankings",
      history: { fixed: "one blocked request with a missing name" },
      corrupt: (trace) =>
        trace.filter((item) => item.checkpoint !== "victorialogs:clients"),
    },
  ],
});
