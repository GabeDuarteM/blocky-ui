import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { z } from "zod";
import { MAX_PREFIX_ROWS, mergePage } from "~/server/logs/merge-page";
import type { ArbitraryValue } from "~/test/oracles";
import { observed, recordErrors } from "~/test/oracles";
import { seekRoundLimit } from "./seek-model";

const costSchema = z.object({
  reads: z.array(z.number()),
  loaded: z.array(z.number()),
  counts: z.number(),
});

const sourceArbitrary = fc.record({
  size: fc.oneof(fc.nat({ max: 6 }), fc.integer({ min: 300, max: 2600 })),
  start: fc.nat({ max: 240 }),
  step: fc.integer({ min: 1, max: 3 }),
  repeat: fc.integer({ min: 1, max: 3 }),
  indexed: fc.boolean(),
  rowsLostAfterCount: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 50 })),
});
const place = fc.constantFrom(
  "start",
  "prefix",
  "middle",
  "edge",
  "end",
  "beyond",
);
const history = fc.record({
  sources: fc.array(sourceArbitrary, { maxLength: 10 }),
  anchor: place,
  delta: fc.integer({ min: -3, max: 3 }),
  limit: fc.integer({ min: 1, max: 20 }),
  alongside: place,
});
type History = ArbitraryValue<typeof history>;
interface Item {
  source: number;
  index: number;
  timestamp: number;
}

const compare = (a: Item, b: Item) =>
  a.timestamp - b.timestamp || a.source - b.source;

function resolve({ sources, anchor, delta, limit, alongside }: History) {
  const resolved = sources.map(
    ({ size, start, step, repeat, indexed, rowsLostAfterCount }, source) => ({
      indexed,
      rowsLostAfterCount,
      items: Array.from({ length: size }, (_, index) => ({
        source,
        index,
        timestamp: start + Math.floor(index / repeat) * step,
      })),
    }),
  );
  const total = resolved.reduce((sum, { items }) => sum + items.length, 0);
  const anchors = {
    start: 0,
    prefix: MAX_PREFIX_ROWS,
    middle: Math.floor(total / 2),
    edge: resolved[0]?.items.length ?? 0,
    end: total,
    beyond: total + 100,
  };
  return {
    sources: resolved,
    offset: Math.max(0, anchors[anchor] + delta),
    alongside: Math.max(0, anchors[alongside] - delta),
    limit,
  };
}
type Plan = ReturnType<typeof resolve>;

const allIndexed = (plan: Plan) =>
  plan.sources.length > 1 && plan.sources.every((item) => item.indexed);
const fresh = (plan: Plan) =>
  plan.sources.every(({ rowsLostAfterCount }) => rowsLostAfterCount === 0);
const readBound = (plan: Plan, offset: number) =>
  offset <= MAX_PREFIX_ROWS
    ? plan.sources.length
    : plan.sources.length * (seekRoundLimit(offset, plan.sources.length) + 1);

const deep = (base: History, overrides: Partial<History["sources"][number]>) =>
  ({
    ...base,
    sources: [0, 1, 2, 3].map((index) => ({
      size: 900 + index * 211,
      start: index * 7,
      step: 1 + (index % 3),
      repeat: 3 - (index % 3),
      indexed: true,
      rowsLostAfterCount: 0,
      ...overrides,
    })),
    anchor: "middle",
  }) satisfies History;

type Source = Parameters<typeof mergePage<Item>>[0][number];

function costFailure(plan: Plan, observedCost: unknown, offsets: number[]) {
  const law = "merge-page";
  const name = offsets.length > 1 ? "shared cost" : "cost";
  const cost = costSchema.safeParse(observedCost);
  if (!cost.success) {
    return differs(name, law, cost.error.message, "a recorded cost");
  }
  const { loaded, counts } = cost.data;
  const reads = cost.data.reads.reduce((sum, n) => sum + n, 0);
  const seeks = offsets.some((offset) => offset > MAX_PREFIX_ROWS);
  const probes = (source: number) =>
    seeks ? Math.max(0, (cost.data.reads[source] ?? 0) - offsets.length) : 0;
  const budget = (source: number) => {
    const size = plan.sources[source]?.items.length ?? 0;
    if (plan.sources.length === 1) {
      return offsets.reduce(
        (sum, offset) => sum + Math.min(plan.limit, Math.max(0, size - offset)),
        0,
      );
    }
    return offsets.length * (MAX_PREFIX_ROWS + plan.limit) + probes(source);
  };
  const allowed = {
    loaded: loaded.map((rows, source) => Math.min(rows, budget(source))),
    reads:
      allIndexed(plan) || !seeks
        ? Math.min(
            reads,
            offsets.reduce((sum, offset) => sum + readBound(plan, offset), 0),
          )
        : reads,
    counts:
      plan.sources.length === 1 ||
      offsets.every((offset) => offset <= MAX_PREFIX_ROWS)
        ? 0
        : counts,
  };
  return differs(name, law, { loaded, reads, counts }, allowed);
}

oracleProperty({
  id: "merge-page",
  owns: ["src/server/logs/merge-page.ts#mergePage"],
  law: {
    statement:
      "A page merged from sorted sources equals the slice of all their rows sorted together, even while another page merges at the same time. It costs little: one source reads only the page and never counts the source in full, several sources load at most MAX_PREFIX_ROWS + limit rows each besides one-row seek probes, sources that count rows before a pivot locate the page in at most sources × (rounds + 1) reads, where a round either removes at least a 1/sources share of the rows still to skip until at most MAX_PREFIX_ROWS remain, ends a short source (once per source), or finds a source shorter than it seemed (at most twice), and a page within the first MAX_PREFIX_ROWS rows reads each source once and counts no source in full. Two pages merging at once over the same sources cost no more than both of their bounds added together.",
    authority:
      "The merged query log for several servers, which pages deep into large databases without loading or counting the rows before the page.",
    limits:
      "Sources are sorted and never gain rows during a page. Rows lost after counting are the source's last rows, as retention removes the oldest entries, and are gone before the page's first read. Rows removed partway through a seek are not covered. Counting in full means calling count(), so a countBefore whose pivot sits after every row is not caught.",
  },
  histories: {
    arbitrary: history,
    fixedSeeds: [1],
    runs: 60,
    bases: 2,
    fixed: [
      {
        name: "two deep pages at once over six indexed sources",
        history: {
          sources: [0, 1, 2, 3, 4, 5].map((index) => ({
            size: 900 + index * 211,
            start: index * 7,
            step: 1 + (index % 3),
            repeat: 3 - (index % 3),
            indexed: true,
            rowsLostAfterCount: 0,
          })),
          anchor: "edge",
          delta: 0,
          limit: 10,
          alongside: "middle",
        },
      },
      {
        name: "ten sources with empty ones around indexed boundaries",
        history: {
          sources: Array.from({ length: 10 }, (_, index) => ({
            size: index % 3 === 0 ? 0 : 1500 + index * 113,
            start: index * 23,
            step: 1,
            repeat: 3,
            indexed: true,
            rowsLostAfterCount: 0,
          })),
          anchor: "prefix",
          delta: 1,
          limit: 11,
          alongside: "start",
        },
      },
      {
        name: "short indexed sources ahead of long ones",
        history: {
          sources: Array.from({ length: 10 }, (_, index) => ({
            size: index < 8 ? 1 : 350,
            start: index < 8 ? index : 20,
            step: 1,
            repeat: 1,
            indexed: true,
            rowsLostAfterCount: 0,
          })),
          anchor: "prefix",
          delta: 3,
          limit: 5,
          alongside: "start",
        },
      },
      {
        name: "dense source ahead of sparse indexed sources",
        history: {
          sources: Array.from({ length: 10 }, (_, index) => ({
            size: index === 0 ? 1000 : 300,
            start: index === 0 ? 0 : 240,
            step: 1,
            repeat: index === 0 ? 3 : 1,
            indexed: true,
            rowsLostAfterCount: 0,
          })),
          anchor: "edge",
          delta: 0,
          limit: 5,
          alongside: "start",
        },
      },
    ],
    states: [
      "indexed seek",
      "counted seek",
      "rows lost after counting",
      "page at the prefix limit",
      "single source",
      "past end",
    ],
    constructed: [
      {
        name: "indexed seek",
        enters: ["indexed seek"],
        build: (base) => deep(base, {}),
      },
      {
        name: "counted seek",
        enters: ["counted seek"],
        build: (base) => deep(base, { indexed: false }),
      },
      {
        name: "rows lost after counting",
        enters: ["counted seek", "rows lost after counting"],
        build: (base) => deep(base, { indexed: false, rowsLostAfterCount: 40 }),
      },
      {
        name: "page at the prefix limit",
        enters: ["page at the prefix limit"],
        build: (base) => ({
          ...deep(base, { indexed: false }),
          anchor: "prefix",
          delta: 0,
        }),
      },
      {
        name: "single source",
        enters: ["single source"],
        build: (base) => ({
          ...base,
          sources: [
            base.sources[0] ?? {
              size: 400,
              start: 0,
              step: 1,
              repeat: 1,
              indexed: true,
              rowsLostAfterCount: 0,
            },
          ],
          anchor: "middle",
        }),
      },
      {
        name: "past end",
        enters: ["past end"],
        build: (base) => ({ ...base, anchor: "beyond" }),
      },
    ],
  },
  resolve,
  reached: (plan) => {
    const states: string[] = [];
    const total = plan.sources.reduce(
      (sum, { items }) => sum + items.length,
      0,
    );
    const filled = plan.sources.filter(({ items }) => items.length > 0);
    if (plan.sources.length === 1) {
      states.push("single source");
    }
    if (plan.offset > MAX_PREFIX_ROWS && plan.offset < total) {
      if (filled.length > 1) {
        states.push(allIndexed(plan) ? "indexed seek" : "counted seek");
      }
      if (!(fresh(plan) || allIndexed(plan))) {
        states.push("rows lost after counting");
      }
    }
    if (plan.offset === MAX_PREFIX_ROWS && filled.length > 1) {
      states.push("page at the prefix limit");
    }
    if (plan.offset >= total) {
      states.push("past end");
    }
    return states;
  },
  model: (plan) => {
    const sorted = plan.sources.flatMap(({ items }) => items).sort(compare);
    return {
      page: sorted.slice(plan.offset, plan.offset + plan.limit),
      alongside: sorted.slice(plan.alongside, plan.alongside + plan.limit),
    };
  },
  driver: recordErrors(async (plan, observe) => {
    const metered = () => {
      const usage: { reads: number; loaded: number }[] = [];
      let counts = 0;
      const sources = plan.sources.map(
        ({ items, indexed, rowsLostAfterCount }) => {
          const used = { reads: 0, loaded: 0 };
          usage.push(used);
          let lost = rowsLostAfterCount;
          return {
            count: () => {
              counts += 1;
              const reported = items.length + lost;
              lost = 0;
              return Promise.resolve(reported);
            },
            countBefore: indexed
              ? (pivot: Item) =>
                  Promise.resolve(
                    items.filter((item) => compare(item, pivot) < 0).length,
                  )
              : undefined,
            read: (offset: number, limit: number) => {
              const rows = items.slice(offset, offset + limit);
              used.reads += 1;
              used.loaded += rows.length;
              return Promise.resolve(rows);
            },
          };
        },
      );
      const cost = () => ({
        reads: usage.map(({ reads }) => reads),
        loaded: usage.map(({ loaded }) => loaded),
        counts,
      });
      return { sources, cost };
    };
    const merge = (sources: Source[], offset: number) =>
      mergePage(sources, { offset, limit: plan.limit }, compare);
    const solo = metered();
    observe("page", await merge(solo.sources, plan.offset));
    observe("cost", solo.cost());
    const shared = metered();
    const [again, alongside] = await Promise.all([
      merge(shared.sources, plan.offset),
      merge(shared.sources, plan.alongside),
    ]);
    observe("page again", again);
    observe("page alongside", alongside);
    observe("shared cost", shared.cost());
  }),
  check: (plan, trace, model) => {
    const law = "merge-page";
    const failure =
      differs("page", law, observed(trace, "page"), model.page) ??
      differs("page again", law, observed(trace, "page again"), model.page) ??
      differs(
        "page alongside",
        law,
        observed(trace, "page alongside"),
        model.alongside,
      );
    if (failure) {
      return failure;
    }
    return (
      costFailure(plan, observed(trace, "cost"), [plan.offset]) ??
      costFailure(plan, observed(trace, "shared cost"), [
        plan.offset,
        plan.alongside,
      ]) ??
      pass
    );
  },
  calibrations: [
    {
      name: "page read from the start of every source",
      law: "merge-page",
      history: { constructed: "indexed seek" },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "cost" &&
          item.value &&
          typeof item.value === "object"
            ? {
                ...item,
                value: { ...item.value, loaded: [1_000_000] },
              }
            : item,
        ),
    },
    {
      name: "row skipped at the page start",
      law: "merge-page",
      history: { constructed: "counted seek" },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "page" && Array.isArray(item.value)
            ? { ...item, value: item.value.slice(1) }
            : item,
        ),
    },
  ],
});
