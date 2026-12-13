import { DatabaseSync } from "node:sqlite";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { supportsScale } from "./matrix";
import { validPage } from "./pagination";

const page = fc.record({
  locale: fc.constantFrom("en-US", "fr-FR", "de-DE", "de-CH", "hi-IN", "ru-RU"),
  current: fc.integer({ min: -1, max: 1_000_000 }),
  total: fc.integer({ min: 1, max: 1_000_000 }),
});

oracleProperty({
  id: "dashboard-page-bounds",
  owns: ["scripts/bombadil/pagination.ts#validPage"],
  law: {
    statement:
      "A displayed page is in bounds exactly when its one-based index does not exceed the total, regardless of digit grouping.",
    authority: "PageNumbers formats both numbers using the browser locale.",
    limits: "Integer labels with Latin digits.",
  },
  histories: {
    arbitrary: page,
    fixedSeeds: [1],
    runs: 40,
    bases: 2,
    fixed: [
      {
        name: "narrow space",
        history: { locale: "fr-FR", current: 1, total: 50_000 },
      },
      {
        name: "grouping dot",
        history: { locale: "de-DE", current: 101, total: 100_000 },
      },
      {
        name: "Swiss grouping",
        history: { locale: "de-CH", current: 1, total: 1000 },
      },
      {
        name: "negative page",
        history: { locale: "en-US", current: -1, total: 10 },
      },
      { name: "zero", history: { locale: "en-US", current: 0, total: 1 } },
    ],
    states: ["last page"],
    constructed: [
      {
        name: "exact upper bound",
        enters: ["last page"],
        build: (input) => ({ ...input, current: input.total }),
      },
    ],
  },
  reached: ({ current, total }) => (current === total ? ["last page"] : []),
  model: ({ current, total }) => current > 0 && current <= total,
  driver: ({ current, total, locale }, observe) => {
    const format = new Intl.NumberFormat(locale);
    const label = `${format.format(current)} / ${format.format(total)}`;
    try {
      observe("valid", validPage(label));
    } catch (error) {
      observe("valid", String(error));
    }
  },
  check: (_, trace, expected) =>
    differs("valid", "dashboard-page-bounds", trace[0]?.value, expected) ??
    pass,
  calibrations: [
    {
      name: "treat grouping as a decimal point",
      law: "dashboard-page-bounds",
      history: { fixed: "grouping dot" },
      corrupt: (trace) => trace.map((item) => ({ ...item, value: false })),
    },
  ],
});

oracleProperty({
  id: "scale-fixture",
  owns: ["scripts/bombadil/matrix.ts#supportsScale"],
  law: {
    statement:
      "The newest 100 queries must fit in the last 24 hours of the fixture and include example.test.",
    authority: "Local dashboard fuzzing in CONTRIBUTING.md",
    limits: "Timestamped synthetic SQLite rows.",
  },
  histories: {
    arbitrary: fc.record({
      recent: fc.integer({ min: 1, max: 120 }),
      domainIndex: fc.integer({ min: 0, max: 120 }),
    }),
    fixedSeeds: [1],
    runs: 20,
    bases: 2,
    fixed: [
      {
        name: "four recent queries",
        history: { recent: 4, domainIndex: 18 },
      },
      {
        name: "domain only in older logs",
        history: { recent: 100, domainIndex: 100 },
      },
      {
        name: "outside the sample",
        history: { recent: 101, domainIndex: 100 },
      },
      { name: "one short", history: { recent: 99, domainIndex: 0 } },
    ],
    states: ["full sample"],
    constructed: [
      {
        name: "exactly enough",
        enters: ["full sample"],
        build: () => ({ recent: 100, domainIndex: 99 }),
      },
    ],
  },
  reached: ({ recent, domainIndex }) =>
    recent >= 100 && domainIndex < 100 ? ["full sample"] : [],
  model: ({ recent, domainIndex }) => domainIndex < 100 && recent >= 100,
  driver: ({ recent, domainIndex }, observe) => {
    using db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE log_entries(request_ts TEXT, question_name TEXT)");
    const add = db.prepare(
      "INSERT INTO log_entries VALUES (datetime('2025-01-31 12:00:00', ?, 'subsec'), ?)",
    );
    const day = 24 * 60 * 60;
    const spacing = day / Math.max(1, recent - 1);
    for (let i = 0; i < 121; i += 1) {
      const age = i < recent ? Math.round(i * spacing) : day + 1;
      add.run(
        `-${age} seconds`,
        i === domainIndex ? "example.test" : "blocked.test",
      );
    }
    try {
      observe("ready", supportsScale(db));
    } catch (error) {
      observe("ready", String(error));
    }
  },
  check: (_, trace, expected) =>
    differs("ready", "scale-fixture", trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "count old rows",
      law: "scale-fixture",
      history: { fixed: "four recent queries" },
      corrupt: (trace) => trace.map((item) => ({ ...item, value: true })),
    },
  ],
});
