import type { LogEntry, QueriesOverTimeEntry } from "~/server/logs/types";
export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const OFF_BOUNDARY = 2 * MINUTE + 30_500;

export const RANGES = {
  "1h": { length: HOUR, bucket: 5 * MINUTE },
  "24h": { length: DAY, bucket: HOUR },
  "7d": { length: 7 * DAY, bucket: 6 * HOUR },
  "30d": { length: 30 * DAY, bucket: DAY },
} as const;
export const RANGE_NAMES = ["1h", "24h", "7d", "30d"] as const;

export function expectedChart(
  rows: Pick<LogEntry, "responseType" | "requestTs">[],
  range: keyof typeof RANGES,
  now: number,
) {
  const { length, bucket } = RANGES[range];
  const start = now - length;
  const bucketOf = (time: number) => Math.floor(time / bucket) * bucket;
  const latest = bucketOf(now);
  const recent = rows.filter((row) => Date.parse(row.requestTs ?? "") >= start);
  const buckets: QueriesOverTimeEntry[] = [];
  for (let time = bucketOf(start); time <= latest; time += bucket) {
    const inBucket = recent.filter(
      (row) =>
        bucketOf(Math.min(Date.parse(row.requestTs ?? ""), now)) === time,
    );
    buckets.push({
      time: new Date(time).toISOString(),
      total: inBucket.length,
      blocked: inBucket.filter((row) => row.responseType === "BLOCKED").length,
      cached: inBucket.filter((row) => row.responseType === "CACHED").length,
    });
  }
  return buckets;
}
