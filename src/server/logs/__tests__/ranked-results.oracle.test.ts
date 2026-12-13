import type { InputType } from "node:zlib";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";
import { BLOCK_SIZE, createRankedResults } from "~/server/logs/ranked-results";
import type { ArbitraryValue } from "~/test/oracles";
import { observed, recordErrors } from "~/test/oracles";
import { searchNames } from "./ranking-model";

// The mutation campaign cuts a test as stuck after 500ms without pending timers
// or I/O, and it can't see zlib's threadpool work, so it would cut healthy runs.
vi.mock("node:zlib", async (importOriginal) => {
  const zlib = await importOriginal<typeof import("node:zlib")>();
  const finishing: (() => void)[] = [];
  const finishTogetherInReverse = (finish: () => void) => {
    if (finishing.push(finish) === 1) {
      setImmediate(() => {
        for (const done of finishing.splice(0).reverse()) {
          done();
        }
      });
    }
  };
  const viaSync =
    (run: (buffer: InputType) => Buffer) =>
    (
      buffer: InputType,
      callback: (error: unknown, result?: Buffer) => void,
    ) => {
      let finish: () => void;
      try {
        const result = run(buffer);
        finish = () => callback(null, result);
      } catch (error) {
        finish = () => callback(error);
      }
      finishTogetherInReverse(finish);
    };
  return {
    ...zlib,
    deflate: viaSync(zlib.deflateSync),
    inflate: viaSync(zlib.inflateSync),
  };
});

const FRAGMENTS = ["café", "CAFÉ", "Straße", "ads", "ADS", "x", "İ", "k", "K"];

const query = fc.oneof(
  fc.record({
    page: fc.record({
      block: fc.oneof(
        { arbitrary: fc.nat({ max: 4 }), weight: 4 },
        { arbitrary: fc.constant("end"), weight: 1 },
      ),
      delta: fc.integer({ min: -2, max: 2 }),
      limit: fc.oneof(fc.nat({ max: 30 }), fc.integer({ min: 500, max: 1100 })),
    }),
  }),
  fc.record({
    search: fc.record({
      text: fc.constantFrom("", ...FRAGMENTS, "missing", ".test"),
      limit: fc.oneof(fc.nat({ max: 12 }), fc.integer({ min: 500, max: 1100 })),
    }),
  }),
);

const history = fc.record({
  size: fc.oneof(fc.nat({ max: 10 }), fc.integer({ min: 500, max: 1600 })),
  fragmentRows: fc.array(
    fc.record({
      at: fc.nat({ max: 1599 }),
      fragment: fc.constantFrom(...FRAGMENTS),
    }),
    { maxLength: 12 },
  ),
  queries: fc.array(query, { minLength: 1, maxLength: 8 }),
  concurrent: fc.boolean(),
});
type History = ArbitraryValue<typeof history>;

function resolve({ size, fragmentRows, queries, concurrent }: History) {
  const fragments = new Map(
    fragmentRows.map(({ at, fragment }) => [at, fragment]),
  );
  return {
    concurrent,
    items: Array.from({ length: size }, (_, index) => ({
      name: `${fragments.get(index) ?? "domain"}-${index}.test`,
      count: size - index,
      blocked: index % 3,
      percentage: ((size - index) / (size * (size + 1))) * 200,
    })),
    queries: queries.map((item) =>
      "page" in item
        ? {
            page: {
              offset: Math.max(
                0,
                (item.page.block === "end"
                  ? size
                  : item.page.block * BLOCK_SIZE) + item.page.delta,
              ),
              limit: item.page.limit,
            },
          }
        : item,
    ),
  };
}
type Plan = ReturnType<typeof resolve>;

const crossesBlock = ({ offset, limit }: { offset: number; limit: number }) =>
  limit > 0 &&
  Math.floor(offset / BLOCK_SIZE) !==
    Math.floor((offset + limit - 1) / BLOCK_SIZE);

oracleProperty({
  id: "compressed-rankings",
  owns: ["src/server/logs/ranked-results.ts#createRankedResults"],
  law: {
    statement:
      "Compressed rankings behave like the ranked array they were built from: the total is its length, a page is the array slice at that offset, and a search returns the first matching rows in rank order, matching name fragments regardless of case, whether the reads run one after another or at the same time.",
    authority: "Dashboard top lists, their pagination, and log suggestions.",
    limits:
      "Case folding is JavaScript's toLowerCase, so fragments that only match under full Unicode case folding are not promised.",
  },
  histories: {
    arbitrary: history,
    fixedSeeds: [1],
    runs: 40,
    bases: 2,
    fixed: [
      {
        name: "pages and searches across compressed blocks",
        history: {
          size: 1300,
          fragmentRows: [
            0, 100, 200, 300, 400, 500, 511, 512, 600, 700, 800, 1200,
          ].map((at) => ({
            at,
            fragment: "café",
          })),
          queries: [
            { page: { block: 0, delta: 0, limit: 25 } },
            { page: { block: 1, delta: -1, limit: 25 } },
            { page: { block: 2, delta: 2, limit: 25 } },
            { page: { block: 3, delta: 0, limit: 25 } },
            { page: { block: "end", delta: -1, limit: 25 } },
            { page: { block: "end", delta: 0, limit: 25 } },
            { search: { text: "CAFÉ", limit: 10 } },
            { search: { text: "missing", limit: 5 } },
          ],
          concurrent: true,
        },
      },
    ],
    states: [
      "page crosses a block",
      "search spans blocks",
      "page past the end",
    ],
    constructed: [
      {
        name: "page crosses a block",
        enters: ["page crosses a block"],
        build: (base): History => ({
          ...base,
          size: Math.max(base.size, 1100),
          queries: [
            { page: { block: 1, delta: -2, limit: 4 } },
            ...base.queries.slice(0, 7),
          ],
        }),
      },
      {
        name: "search spans blocks",
        enters: ["search spans blocks"],
        build: (base): History => ({
          ...base,
          size: Math.max(base.size, 1100),
          fragmentRows: [
            ...base.fragmentRows
              .filter(({ fragment }) => fragment.toLowerCase() !== "ads")
              .slice(0, 10),
            { at: 510, fragment: "ads" },
            { at: 1030, fragment: "ADS" },
          ],
          queries: [
            { search: { text: "ADS", limit: 2 } },
            ...base.queries.slice(0, 7),
          ],
        }),
      },
      {
        name: "page past the end",
        enters: ["page past the end"],
        build: (base): History => ({
          ...base,
          size: Math.min(base.size, 10),
          queries: [
            { page: { block: 1, delta: 0, limit: 4 } },
            ...base.queries.slice(0, 7),
          ],
        }),
      },
    ],
  },
  resolve,
  reached: (plan: Plan) => {
    const states = new Set<string>();
    for (const item of plan.queries) {
      if ("page" in item) {
        const shown = {
          offset: item.page.offset,
          limit: Math.min(
            item.page.limit,
            plan.items.length - item.page.offset,
          ),
        };
        if (crossesBlock(shown)) {
          states.add("page crosses a block");
        }
        if (item.page.offset >= plan.items.length) {
          states.add("page past the end");
        }
        continue;
      }
      const text = item.search.text.toLowerCase();
      const hits = plan.items
        .map((row, index) => ({ row, index }))
        .filter(({ row }) => row.name.toLowerCase().includes(text))
        .slice(0, item.search.limit);
      const first = hits[0]?.index;
      const last = hits.at(-1)?.index;
      if (
        first !== undefined &&
        last !== undefined &&
        Math.floor(first / BLOCK_SIZE) !== Math.floor(last / BLOCK_SIZE)
      ) {
        states.add("search spans blocks");
      }
    }
    return states;
  },
  model: ({ items, queries }) => ({
    totalCount: items.length,
    answers: queries.map((item) =>
      "page" in item
        ? items.slice(item.page.offset, item.page.offset + item.page.limit)
        : searchNames(items, item.search.text, item.search.limit),
    ),
  }),
  driver: recordErrors(async ({ items, queries, concurrent }, observe) => {
    const results = await createRankedResults(items);
    observe("totalCount", results.totalCount);
    const answer = (item: Plan["queries"][number]) =>
      "page" in item
        ? results.page(item.page.offset, item.page.limit)
        : results.search(item.search.text, item.search.limit);
    if (concurrent) {
      for (const value of await Promise.all(queries.map(answer))) {
        observe("answer", value);
      }
      return;
    }
    for (const item of queries) {
      // biome-ignore lint/performance/noAwaitInLoops: Each query reads the same compressed blocks in the order the dashboard asks for them.
      observe("answer", await answer(item));
    }
  }),
  check: (_, trace, model) =>
    differs(
      "rankings",
      "compressed-rankings",
      {
        totalCount: observed(trace, "totalCount"),
        answers: trace
          .filter((item) => item.checkpoint === "answer")
          .map((item) => item.value),
      },
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "search stops at the first block",
      law: "compressed-rankings",
      history: { constructed: "search spans blocks" },
      corrupt: (trace) => {
        const index = trace.findIndex((item) => item.checkpoint === "answer");
        return trace.map((item, at) =>
          at === index && Array.isArray(item.value)
            ? { ...item, value: item.value.slice(0, 1) }
            : item,
        );
      },
    },
  ],
});
