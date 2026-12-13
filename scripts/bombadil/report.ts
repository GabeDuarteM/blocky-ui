import { z } from "zod";

export function readSamples(json: string) {
  return z
    .array(z.object({ action: z.string(), ms: z.number().nonnegative() }))
    .parse(JSON.parse(json));
}

export function timings(samples: ReturnType<typeof readSamples>) {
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
  const violations = samples.filter((sample) => sample.ms >= 1000).length;
  return { violations, summary, samples };
}
