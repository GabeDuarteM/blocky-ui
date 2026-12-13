import { z } from "zod";
import { timingBudgetMs } from "./loading";

export const loadingWait = z.object({
  navigation: z.number(),
  id: z.int(),
  region: z.string(),
  start: z.number().nonnegative(),
  ms: z.number().min(timingBudgetMs),
  unfinished: z.boolean(),
});

const measurements = z.object({
  samples: z.array(
    z.object({ action: z.string(), ms: z.number().nonnegative() }),
  ),
  loading: z.array(loadingWait),
});

export type Measurements = z.infer<typeof measurements>;

export function readMeasurements(json: string) {
  return measurements.parse(JSON.parse(json));
}

export function timings(samples: Measurements["samples"]) {
  const summary = Object.entries(
    Object.groupBy(samples, (sample) => sample.action),
  ).map(([action, group]) => {
    const times = (group ?? [])
      .map((sample) => sample.ms)
      .sort((a, b) => a - b);
    const percentile = (fraction: number) =>
      times[Math.ceil(times.length * fraction) - 1] ?? 0;
    return {
      action,
      count: times.length,
      median:
        (percentile(0.5) + (times[Math.floor(times.length / 2)] ?? 0)) / 2,
      p95: percentile(0.95),
      p99: percentile(0.99),
      max: times.at(-1),
    };
  });
  const violations = samples.filter(
    (sample) => sample.ms >= timingBudgetMs,
  ).length;
  return { violations, summary, samples };
}
