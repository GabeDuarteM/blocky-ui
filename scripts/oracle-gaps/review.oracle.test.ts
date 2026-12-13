import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import type { Mutation } from "./review";
import { compareReviews, coverage, identify } from "./review";

const change = fc.constantFrom(
  "unchanged",
  "implementation",
  "law",
  "new owner",
  "class",
  "outcome",
  "killed",
  "unowned",
  "absent",
  "still caught",
  "lost catch",
  "missing catch",
  "regression",
  "shared law",
);
const history = fc.record({
  partial: fc.boolean(),
  changes: fc.array(change, { minLength: 1, maxLength: 10 }),
});

oracleProperty({
  id: "gap-reviews",
  owns: [
    "scripts/oracle-gaps/review.ts#compareReviews",
    "scripts/oracle-gaps/review.ts#coverage",
  ],
  law: {
    statement:
      "Recheck each edited oracle once when its gaps and production sources are unchanged. Every previously caught mutation must still be caught. Only full runs establish missing keys and new coverage.",
    authority: "Contributing guide, reviewing mutation gaps.",
    limits:
      "Each site starts as a reviewed gap or a reproducible catch. Every run also includes a new gap, catch and unowned site.",
  },
  histories: {
    arbitrary: history,
    runs: 40,
    fixedSeeds: [1],
    bases: 2,
    fixed: [
      {
        name: "one new catch masks the loss of another owner",
        history: { partial: false, changes: ["lost catch", "still caught"] },
      },
      {
        name: "a partial check can expose a regression but cannot prove removal",
        history: { partial: true, changes: ["missing catch", "regression"] },
      },
      {
        name: "two gaps share one edited oracle",
        history: {
          partial: false,
          changes: ["shared law", "unchanged", "missing catch"],
        },
      },
      {
        name: "one fix hides a new gap in the total",
        history: { partial: false, changes: ["killed"] },
      },
      {
        name: "partial rerun omits a reviewed gap",
        history: { partial: true, changes: ["absent", "unchanged"] },
      },
    ],
    states: ["changed inputs"],
    constructed: [
      {
        name: "same key, different evidence",
        enters: ["changed inputs"],
        build: (base) => ({
          ...base,
          changes: [
            "implementation",
            "law",
            "new owner",
            "class",
            "outcome",
            ...base.changes.slice(0, 5),
          ],
        }),
      },
    ],
  },
  reached: ({ changes }) => (changes.includes("law") ? ["changed inputs"] : []),
  model: ({ partial, changes }) => {
    const matching = (...edits: typeof changes) =>
      changes.flatMap((edit, i) => (edits.includes(edit) ? [i] : []));
    return {
      added: [changes.length],
      changedOracles: [
        ...(changes.includes("shared law") ? ["shared"] : []),
        ...matching("law").map((i) => `law-${i}`),
      ].sort(),
      changed: matching("implementation", "new owner", "class", "outcome"),
      reviewed: matching("unchanged", "shared law", "law"),
      resolved: matching("killed"),
      lostOwnership: matching("unowned", "lost catch"),
      missing: partial ? [] : matching("absent", "missing catch"),
      regressed: matching("regression"),
      newlyCaught: partial ? [] : [changes.length],
    };
  },
  driver: ({ partial, changes }, observe) => {
    const mutation = (index: number): Mutation => ({
      key: `site-${index}`,
      source: `source-${index}`,
      function: "read",
      operator: "if-true",
      class: "not-observed",
      outcome: "survived",
      oracleFiles: [`law-${index}`, "shared"],
    });
    try {
      const initial = changes.map((edit, i) => ({
        ...mutation(i),
        outcome: [
          "missing catch",
          "lost catch",
          "still caught",
          "regression",
        ].includes(edit)
          ? "killed"
          : "survived",
      }));
      const first = compareReviews(
        { reviews: new Map(), caught: [], oracles: {} },
        initial,
        () => "original",
        false,
      );
      const keys = initial.map(identify);
      const reviews = new Map(Object.entries(first.added));
      const files = new Set<string>();
      const results = changes.flatMap((edit, i) => {
        const result = mutation(i);
        result.oracleFiles.reverse();
        switch (edit) {
          case "shared law":
            files.add("shared");
            break;
          case "still caught":
            result.outcome = "killed";
            break;
          case "lost catch":
            result.outcome = "unowned";
            break;
          case "missing catch":
          case "absent":
            return [];
          case "implementation":
            files.add(result.source);
            break;
          case "law":
            files.add(`law-${i}`);
            break;
          case "new owner":
            result.oracleFiles.push("extra");
            break;
          case "outcome":
            result.outcome = "unreached";
            break;
          case "class":
            result.class = "not-distinguished";
            break;
          case "killed":
          case "unowned":
            result.outcome = edit;
            break;
          default:
            break;
        }
        return [result];
      });
      results.push(
        { ...mutation(0), key: "new site" },
        { ...mutation(0), key: "other fix", outcome: "killed" },
        { ...mutation(0), key: "other warning", outcome: "unowned" },
      );
      const report = compareReviews(
        { reviews, ...coverage(initial, () => "original") },
        results,
        (file) => (files.has(file) ? "edited" : "original"),
        partial,
      );
      const index = (key: string) =>
        keys.includes(key) ? keys.indexOf(key) : changes.length;
      observe(
        "report",
        Object.fromEntries(
          Object.entries(report).map(([name, group]) => [
            name,
            name === "changedOracles"
              ? report.changedOracles.toSorted()
              : (Array.isArray(group) ? group : Object.keys(group))
                  .map(index)
                  .sort((a, b) => a - b),
          ]),
        ),
      );
    } catch (error) {
      observe("error", String(error));
    }
  },
  check: (_, trace, expected) =>
    differs("report", "gap-reviews", trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "new gap is hidden",
      law: "gap-reviews",
      history: { fixed: "one fix hides a new gap in the total" },
      corrupt: () => [],
    },
  ],
});
