import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { logPages } from "./log-pages";

const history = fc.record({
  count: fc.integer({ min: 0, max: 2500 }),
  exhaustive: fc.boolean(),
  initialSize: fc.constantFrom("10", "100"),
});

oracleProperty({
  id: "log-page-coverage",
  owns: [
    "scripts/bombadil/log-pages.ts#logPages",
    "scripts/bombadil/log-pages.ts#windows",
  ],
  law: {
    statement:
      "For each result, visit the first, lower middle and last page at every size, starting at the selected size. Check the empty state once per size and explain duplicate pages. Default runs visit the first ten rows.",
    authority:
      "Dashboard log pagination in the local Bombadil campaign and the row sizes in DataTable.",
    limits: "Synthetic query results with contiguous row offsets.",
  },
  histories: {
    arbitrary: history,
    fixedSeeds: [1],
    runs: 40,
    bases: 2,
    fixed: [
      {
        name: "empty result",
        history: { count: 0, exhaustive: true, initialSize: "10" },
      },
      {
        name: "single full page",
        history: { count: 10, exhaustive: true, initialSize: "100" },
      },
      {
        name: "two pages with a partial last page",
        history: { count: 11, exhaustive: true, initialSize: "10" },
      },
      {
        name: "default",
        history: { count: 100, exhaustive: false, initialSize: "10" },
      },
    ],
    states: ["three distinct pages"],
    constructed: [
      {
        name: "all sizes have a middle page",
        enters: ["three distinct pages"],
        build: (input) => ({ ...input, count: 201, exhaustive: true }),
      },
    ],
  },
  reached: ({ count, exhaustive }) =>
    count > 200 && exhaustive ? ["three distinct pages"] : [],
  model: ({ count, exhaustive, initialSize }) => {
    const sizes = initialSize === "100" ? [100, 50, 20, 10] : [10, 20, 50, 100];
    return (exhaustive ? sizes : [10]).flatMap((width) => {
      const chunks: { start: number; end: number }[] = [];
      for (let offset = 0; offset < Math.max(count, 1); offset += width) {
        chunks.push({ start: offset, end: Math.min(count, offset + width) });
      }
      const selected = [
        ["first", 0],
        ["middle", Math.floor((chunks.length - 1) / 2)],
        ["last", chunks.length - 1],
      ] as const;
      const duplicate = count === 0 ? "empty result" : "same page as first";
      return selected.slice(0, exhaustive ? 3 : 1).map(([position, index]) => ({
        ...chunks[index],
        position,
        page: index + 1,
        pages: chunks.length,
        skip: position !== "first" && index === 0 ? duplicate : undefined,
        baseline: position === "first" && width === 10,
        size: String(width),
        suffix: ` / ${width} rows / ${position}`,
      }));
    });
  },
  driver: ({ count, exhaustive, initialSize }, observe) => {
    try {
      observe("log pages", logPages(count, exhaustive, initialSize));
    } catch (error) {
      observe("log pages", String(error));
    }
  },
  check: (_, trace, expected) =>
    differs("log pages", "log-page-coverage", trace[0]?.value, expected) ??
    pass,
  calibrations: [
    {
      name: "dropped a partial last page",
      law: "log-page-coverage",
      history: { fixed: "two pages with a partial last page" },
      corrupt: (trace) =>
        trace.map((item) => ({
          ...item,
          value: Array.isArray(item.value)
            ? item.value.filter((_v, i) => i !== 2)
            : item.value,
        })),
    },
  ],
});
