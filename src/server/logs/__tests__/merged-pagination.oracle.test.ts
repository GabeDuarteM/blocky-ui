import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { z } from "zod";
import { MAX_PREFIX_ROWS } from "~/server/logs/merge-page";
import type { ArbitraryValue } from "~/test/oracles";
import { recordErrors } from "~/test/oracles";
import type { Failure } from "./coordinator-fixtures";
import { SOURCE_FAILURE, withCoordinator } from "./coordinator-fixtures";
import { seekRoundLimit } from "./seek-model";
import { makeEntry } from "./setup";

const BASE = Date.UTC(2026, 8, 10, 12);
const IDS = ["a", "b", "c", "d"];
const SELECTED = "selected";
const UNSELECTED = "unselected";
const UNCLAIMED = "unclaimed";
const HOSTNAMES = [SELECTED, SELECTED, UNSELECTED, UNCLAIMED];

const source = fc.record({
  kind: fc.constantFrom("sqlite", "csv"),
  size: fc.oneof(fc.nat({ max: 8 }), fc.integer({ min: 200, max: 600 })),
  start: fc.nat({ max: 4 }),
  step: fc.integer({ min: 1, max: 3 }),
  repeat: fc.integer({ min: 1, max: 3 }),
  failure: fc.oneof(
    { arbitrary: fc.constant<Failure>("none"), weight: 18 },
    { arbitrary: fc.constantFrom<Failure>("connect", "query"), weight: 2 },
    {
      arbitrary: fc.record({ afterAnswers: fc.integer({ min: 1, max: 12 }) }),
      weight: 1,
    },
  ),
});
const history = fc.record({
  sources: fc.array(source, { minLength: 1, maxLength: IDS.length }),
  anchor: fc.constantFrom("start", "seek", "middle", "edge", "end"),
  delta: fc.integer({ min: -3, max: 3 }),
  limit: fc.integer({ min: 1, max: 40 }),
  configReversed: fc.boolean(),
  narrowedBy: fc.constantFrom("nothing", "blocked", "server"),
});
type History = ArbitraryValue<typeof history>;
type Source = History["sources"][number];

function resolve({
  sources,
  anchor,
  delta,
  limit,
  configReversed,
  narrowedBy,
}: History) {
  const resolved = sources.map(
    ({ kind, size, start, step, repeat, failure }, index) => {
      const id = IDS[index] ?? String(index);
      const rows = Array.from({ length: size }, (_, row) => {
        const second = start + Math.floor(row / repeat) * step;
        return {
          name: `${id}-${second}.test`,
          time: BASE - second * 1000,
          responseType: second % 3 === 0 ? "BLOCKED" : "RESOLVED",
          hostname: HOSTNAMES[second % HOSTNAMES.length] ?? SELECTED,
        };
      });
      return {
        id,
        kind,
        failure,
        rows,
        matching: rows.filter(({ responseType, hostname }) =>
          narrowedBy === "blocked"
            ? responseType === "BLOCKED"
            : narrowedBy !== "server" || hostname !== UNSELECTED,
        ),
      };
    },
  );
  const total = resolved.reduce(
    (sum, { matching }) => sum + matching.length,
    0,
  );
  const anchors = {
    start: 0,
    seek: MAX_PREFIX_ROWS,
    middle: Math.floor(total / 2),
    edge: resolved[0]?.matching.length ?? 0,
    end: total,
  };
  const offset = Math.max(0, anchors[anchor] + delta);
  const filters = narrowedBy === "blocked" ? { responseType: "BLOCKED" } : {};
  return {
    sources: configReversed ? resolved.toReversed() : resolved,
    narrowedBy,
    pages: [
      { offset, limit, ...filters },
      { offset: offset + limit, limit, ...filters },
    ],
  };
}
type Plan = ReturnType<typeof resolve>;

const alwaysFailing = (plan: Plan) =>
  new Set(
    plan.sources
      .filter(({ failure }) => failure === "connect" || failure === "query")
      .map(({ id }) => id),
  );

const merged = (plan: Plan, excluded: ReadonlySet<string>) =>
  plan.sources
    .filter(({ id }) => !excluded.has(id))
    .flatMap(({ id, matching }) => matching.map((row) => ({ ...row, id })))
    .sort(
      (a, b) => b.time - a.time || Number(a.id > b.id) - Number(a.id < b.id),
    );

const failsLate = (plan: Plan) =>
  new Set(
    plan.sources
      .filter(({ failure }) => typeof failure === "object")
      .map(({ id }) => id),
  );

const refusedByPage = (
  trace: ReadonlyArray<{ checkpoint: string; value: unknown }>,
) =>
  trace
    .filter(({ checkpoint }) => checkpoint === "refused")
    .map(({ value }) => new Set(z.array(z.string()).catch([]).parse(value)));

const callBound = (plan: Plan, page: number, failed: number) => {
  const offset = plan.pages[page]?.offset ?? 0;
  const merges = failed + 1;
  if (offset <= MAX_PREFIX_ROWS || plan.sources.length === 1) {
    return merges;
  }
  const seekRounds = seekRoundLimit(offset, plan.sources.length) + failed;
  const probeAndCountBeforePerRound = 2;
  const countsAndPageRead = 4;
  const snapshot = 1;
  return (
    merges * (probeAndCountBeforePerRound * seekRounds + countsAndPageRead) +
    snapshot
  );
};

const ties = (base: History, configReversed: boolean): History => ({
  ...base,
  sources: [0, 1].map(() => ({
    kind: base.sources[0]?.kind ?? "sqlite",
    size: 6,
    start: 0,
    step: 1,
    repeat: 1,
    failure: "none",
  })),
  anchor: "start",
  delta: 3,
  configReversed,
  narrowedBy: "nothing",
});

const deep = (base: History, kinds: Source["kind"][]): History => ({
  ...base,
  sources: kinds.map((kind, index) => ({
    kind,
    size: 300 + index * 50,
    start: 0,
    step: 1 + (index % 2),
    repeat: 2 - (index % 2),
    failure: "none",
  })),
  anchor: "middle",
  narrowedBy: "nothing",
});

const narrowedSeek = (
  base: History,
  narrowedBy: History["narrowedBy"],
): History => ({
  ...base,
  sources: [600, 540].map((size, index) => ({
    kind: "sqlite",
    size,
    start: 0,
    step: index + 1,
    repeat: 1,
    failure: "none",
  })),
  anchor: "seek",
  delta: 3,
  narrowedBy,
});

const failingSeek = (
  base: History,
  index: number,
  failure: Failure,
): History => {
  const seek = deep(base, ["sqlite", "sqlite", "sqlite"]);
  return {
    ...seek,
    delta: 0,
    limit: 20,
    sources: seek.sources.map((item, at) =>
      at === index ? { ...item, failure } : item,
    ),
  };
};

oracleProperty({
  id: "merged-pagination",
  owns: ["src/server/logs/coordinator.ts#rows"],
  law: {
    statement:
      "A page of logs from several sources equals the page at the same offset of every matching row from all readable sources, newest first, with timestamp ties ordered by source id, and shows each timestamp in ISO 8601 UTC. While the same sources stay readable, consecutive pages neither skip nor repeat a row, and a page at offset 256 or less, or when only one source is selected, calls each source at most once, and once more for each source that fails on it, while a deeper page from several sources calls each source no more often than the merge-page seek's worst case, once and once more for each source that fails on it. With servers sharing a source, rows of the servers that are not selected are left out, and rows that no server claims stay without a server. Each source that cannot be read is left out and reported once per page, and a source that fails partway through a page is left out of that whole page and reported, and of later pages while it keeps failing.",
    authority:
      "The merged query log shown for several servers, and its page navigation.",
    limits:
      "Rows that one source repeats at a timestamp are identical, so a source's own tie order is left to the provider oracles. SQLite stands in for the indexed SQL providers and an undated CSV log for providers without timestamp counts. For a deeper page from several sources the call bound is the seek's worst case, so an extra merge that stays within it is not caught there.",
  },
  histories: {
    arbitrary: history,
    fixedSeeds: [1],
    runs: 20,
    bases: 2,
    fixed: [
      {
        name: "ties across the indexed seek threshold",
        history: {
          sources: [
            {
              kind: "sqlite",
              size: 400,
              start: 0,
              step: 1,
              repeat: 2,
              failure: "none",
            },
            {
              kind: "sqlite",
              size: 400,
              start: 0,
              step: 1,
              repeat: 2,
              failure: "none",
            },
          ],
          anchor: "seek",
          delta: 1,
          limit: 20,
          configReversed: false,
          narrowedBy: "nothing",
        },
      },
      {
        name: "page exactly at the seek threshold",
        history: {
          sources: [
            {
              kind: "sqlite",
              size: 300,
              start: 0,
              step: 2,
              repeat: 1,
              failure: "none",
            },
            {
              kind: "sqlite",
              size: 300,
              start: 1,
              step: 2,
              repeat: 1,
              failure: "none",
            },
          ],
          anchor: "seek",
          delta: 0,
          limit: 5,
          configReversed: false,
          narrowedBy: "nothing",
        },
      },
      {
        name: "deep page from a single source",
        history: {
          sources: [
            {
              kind: "sqlite",
              size: 400,
              start: 0,
              step: 1,
              repeat: 1,
              failure: "none",
            },
          ],
          anchor: "seek",
          delta: 3,
          limit: 5,
          configReversed: false,
          narrowedBy: "nothing",
        },
      },
      {
        name: "out of order rows across a CSV and a SQL source",
        history: {
          sources: [
            {
              kind: "csv",
              size: 2,
              start: 0,
              step: 2,
              repeat: 1,
              failure: "none",
            },
            {
              kind: "sqlite",
              size: 1,
              start: 1,
              step: 1,
              repeat: 1,
              failure: "none",
            },
          ],
          anchor: "start",
          delta: 0,
          limit: 1,
          configReversed: false,
          narrowedBy: "nothing",
        },
      },
    ],
    states: [
      "indexed seek",
      "counted seek",
      "seek beside repeated timestamps",
      "filtered seek",
      "seek over shared sources",
      "tie at page start",
      "tie listed out of id order",
      "unreadable source",
      "source fails during a seek",
      "source fails after answering",
      "past end",
    ],
    constructed: [
      {
        name: "indexed seek",
        enters: ["indexed seek"],
        build: (base) => deep(base, ["sqlite", "sqlite", "sqlite"]),
      },
      {
        name: "counted seek",
        enters: ["counted seek"],
        build: (base) => deep(base, ["csv", "sqlite"]),
      },
      {
        name: "seek beside repeated timestamps",
        enters: ["indexed seek", "seek beside repeated timestamps"],
        build: (base): History => ({
          ...base,
          sources: [376, 456].map((size) => ({
            kind: "sqlite",
            size,
            start: 1,
            step: 2,
            repeat: 3,
            failure: "none",
          })),
          anchor: "edge",
          delta: -1,
          limit: 25,
          narrowedBy: "nothing",
        }),
      },
      {
        name: "filtered seek",
        enters: ["indexed seek", "filtered seek"],
        build: (base) => narrowedSeek(base, "blocked"),
      },
      {
        name: "seek over shared sources",
        enters: ["indexed seek", "seek over shared sources"],
        build: (base) => narrowedSeek(base, "server"),
      },
      {
        name: "tie at page start",
        enters: ["tie at page start"],
        build: (base) => ties(base, false),
      },
      {
        name: "tie listed out of id order",
        enters: ["tie at page start", "tie listed out of id order"],
        build: (base) => ties(base, true),
      },
      {
        name: "unreadable source",
        enters: ["unreadable source"],
        build: (base): History => ({
          ...base,
          sources: [
            ...base.sources.slice(0, IDS.length - 1),
            {
              kind: "sqlite",
              size: 3,
              start: 0,
              step: 1,
              repeat: 1,
              failure: base.configReversed ? "connect" : "query",
            },
          ],
          anchor: "start",
        }),
      },
      {
        name: "source refuses its snapshot",
        enters: ["indexed seek", "unreadable source"],
        build: (base) => failingSeek(base, 1, "query"),
      },
      {
        name: "source fails during a seek",
        enters: [
          "indexed seek",
          "unreadable source",
          "source fails during a seek",
        ],
        build: (base) => failingSeek(base, 1, { afterAnswers: 1 }),
      },
      {
        name: "source fails after answering",
        enters: ["indexed seek", "source fails after answering"],
        build: (base) => failingSeek(base, 1, { afterAnswers: 3 }),
      },
      {
        name: "source fails on a count during a seek",
        enters: ["indexed seek", "source fails after answering"],
        build: (base) => failingSeek(base, 2, { afterAnswers: 2 }),
      },
      {
        name: "past end",
        enters: ["past end"],
        build: (base) => ({ ...base, anchor: "end", delta: 1 }),
      },
    ],
  },
  resolve,
  reached: (plan, trace) => {
    const states: string[] = [];
    const all = merged(plan, alwaysFailing(plan));
    const [page] = plan.pages;
    const offset = page?.offset ?? 0;
    const readers = plan.sources.filter(
      ({ id }) => !alwaysFailing(plan).has(id),
    );
    const filled = readers.filter(({ matching }) => matching.length > 0);
    if (offset > MAX_PREFIX_ROWS && offset < all.length && filled.length > 1) {
      states.push(
        readers.every(({ kind }) => kind === "sqlite")
          ? "indexed seek"
          : "counted seek",
      );
      const repeats = filled.some(
        ({ matching }) =>
          new Set(matching.map(({ time }) => time)).size < matching.length,
      );
      const edge = filled.some(
        ({ matching }) => Math.abs(matching.length - offset) <= 3,
      );
      if (repeats && edge) {
        states.push("seek beside repeated timestamps");
      }
      if (plan.narrowedBy === "blocked") {
        states.push("filtered seek");
      }
      if (plan.narrowedBy === "server") {
        states.push("seek over shared sources");
      }
    }
    const before = all[offset - 1];
    const first = all[offset];
    if (before && first && before.time === first.time) {
      states.push("tie at page start");
      if (plan.sources[0]?.id !== IDS[0]) {
        states.push("tie listed out of id order");
      }
    }
    const unreadable = plan.sources.some(({ failure }) => failure !== "none");
    if (unreadable) {
      states.push("unreadable source");
    }
    const late = failsLate(plan);
    const refused = refusedByPage(trace);
    if (
      states.includes("indexed seek") &&
      [...(refused[0] ?? [])].some((id) => late.has(id))
    ) {
      states.push("source fails during a seek");
    }
    if (offset >= all.length) {
      states.push("past end");
    }
    if (refused.some((ids) => [...ids].some((id) => late.has(id)))) {
      states.push("source fails after answering");
    }
    return states;
  },
  model: (plan, trace) => {
    const late = failsLate(plan);
    const refused = refusedByPage(trace);
    return plan.pages.map(({ offset, limit }, index) => {
      const failedLate = [...(refused[index] ?? [])].filter((id) =>
        late.has(id),
      );
      const excluded = new Set([...alwaysFailing(plan), ...failedLate]);
      return {
        items: merged(plan, excluded)
          .slice(offset, offset + limit)
          .map(({ id, name, time, hostname }) => [
            id,
            plan.narrowedBy === "server" && hostname === UNCLAIMED ? null : id,
            name,
            new Date(time).toISOString(),
          ]),
        diagnostics: [...excluded]
          .sort((a, b) => a.localeCompare(b))
          .map((sourceId) => ({ sourceId, message: SOURCE_FAILURE })),
      };
    });
  },
  driver: recordErrors((plan, observe) =>
    withCoordinator(
      plan.sources.map(({ id, kind, rows, failure }) => ({
        id,
        kind,
        failure,
        entries: rows.map(({ name, time, responseType, hostname }) =>
          makeEntry({
            questionName: name,
            requestTs: new Date(time).toISOString(),
            responseType,
            hostname,
          }),
        ),
      })),
      Object.fromEntries(
        plan.sources.flatMap(({ id }) =>
          plan.narrowedBy === "server"
            ? [
                [id, { source: id, hostname: SELECTED }],
                [`${id}-unselected`, { source: id, hostname: UNSELECTED }],
              ]
            : [[id, { source: id }]],
        ),
      ),
      async (logs, { refusals, calls }) => {
        const ids = plan.sources.map(({ id }) => id);
        for (const page of plan.pages) {
          const callsBefore = new Map(calls);
          const refusalsBefore = new Map(refusals);
          // biome-ignore lint/performance/noAwaitInLoops: Consecutive pages read the same providers one after another, as the query log does.
          const result = await logs.rows(ids, page);
          observe("page", {
            items: result.items.map((item) => [
              item.sourceId,
              item.serverId,
              item.questionName,
              item.requestTs,
            ]),
            diagnostics: result.diagnostics.toSorted((a, b) =>
              a.sourceId.localeCompare(b.sourceId),
            ),
          });
          observe(
            "refused",
            ids.filter(
              (id) => (refusals.get(id) ?? 0) > (refusalsBefore.get(id) ?? 0),
            ),
          );
          observe(
            "calls",
            ids.map((id) => (calls.get(id) ?? 0) - (callsBefore.get(id) ?? 0)),
          );
        }
      },
    ),
  ),
  check: (plan, trace, model) => {
    const law = "merged-pagination";
    const values = (checkpoint: string) =>
      trace
        .filter((item) => item.checkpoint === checkpoint)
        .map(({ value }) => value);
    const pages = differs("page", law, values("page"), model);
    if (pages) {
      return pages;
    }
    const calls = z.array(z.array(z.number())).parse(values("calls"));
    const refused = refusedByPage(trace);
    return (
      differs(
        "calls",
        law,
        calls,
        calls.map((perSource, index) =>
          perSource.map((count) =>
            Math.min(count, callBound(plan, index, refused[index]?.size ?? 0)),
          ),
        ),
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "empty page at a tie",
      law: "merged-pagination",
      history: { constructed: "tie at page start" },
      corrupt: (trace) =>
        trace.map((item, index) =>
          index === 0
            ? { ...item, value: { items: [], diagnostics: [] } }
            : item,
        ),
    },
  ],
});
