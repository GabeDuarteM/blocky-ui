import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { readMeasurements, timings } from "./report";

const wait = {
  navigation: 1,
  id: 2,
  region: "Chart",
  start: 100,
  ms: 1200,
  unfinished: true,
};

const history = fc.array(
  fc.record({
    action: fc.constantFrom("load", "search", "clear"),
    ms: fc.oneof(
      fc.integer({ min: 0, max: 2000 }),
      fc.constantFrom(999.9, 1000, 1000.1),
    ),
  }),
  { maxLength: 200 },
);

oracleProperty({
  id: "browser-timings",
  owns: [
    "scripts/bombadil/report.ts#readMeasurements",
    "scripts/bombadil/report.ts#timings",
  ],
  law: {
    statement:
      "Count every interaction at or over one second. Summarize each action independently and preserve slow loading intervals separately from the original samples.",
    authority: "Local dashboard fuzzing in CONTRIBUTING.md",
    limits:
      "Finite browser timings in milliseconds. Percentiles use nearest ranks.",
  },
  histories: {
    arbitrary: history,
    fixedSeeds: [1],
    runs: 50,
    bases: 3,
    fixed: [
      {
        name: "one slow interaction among repeats",
        history: [
          { action: "load", ms: 1000 },
          { action: "search", ms: 999.9 },
          { action: "load", ms: 3 },
        ],
      },
    ],
    states: ["long run"],
    constructed: [
      {
        name: "different tail percentiles",
        enters: ["long run"],
        build: (samples) => [
          ...samples.slice(0, 99),
          ...Array.from({ length: 101 }, (_, ms) => ({
            action: "load" as const,
            ms,
          })),
        ],
      },
    ],
  },
  reached: (samples) => (samples.length >= 101 ? ["long run"] : []),
  model: (samples) => {
    const summary = Array.from(
      new Set(samples.map((sample) => sample.action)),
      (action) => {
        const values = samples
          .filter((sample) => sample.action === action)
          .map((sample) => sample.ms)
          .sort((a, b) => b - a);
        const count = values.length;
        return {
          action,
          count,
          median:
            ((values[Math.floor(count / 2)] ?? 0) +
              (values[Math.floor((count - 1) / 2)] ?? 0)) /
            2,
          p95: values[Math.floor(count / 20)],
          p99: values[Math.floor(count / 100)],
          max: values[0],
        };
      },
    );
    return {
      loading: [wait],
      samples,
      summary,
      violations:
        samples.length - samples.filter((sample) => sample.ms < 1000).length,
    };
  },
  driver: (samples, observe) => {
    try {
      const measurements = readMeasurements(
        JSON.stringify({ samples, loading: [wait] }),
      );
      observe("timings", {
        ...timings(measurements.samples),
        loading: measurements.loading,
      });
    } catch (error) {
      observe("timings", String(error));
    }
  },
  check: (_, trace, expected) =>
    differs("timings", "browser-timings", trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "the slow sample was ignored",
      law: "browser-timings",
      history: { fixed: "one slow interaction among repeats" },
      corrupt: (trace) =>
        trace.map((item) => ({
          ...item,
          value:
            typeof item.value === "object"
              ? { ...item.value, violations: 0 }
              : item.value,
        })),
    },
  ],
});
