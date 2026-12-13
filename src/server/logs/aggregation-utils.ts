import type { TimeRange } from "~/lib/constants";
import type {
  LogEntry,
  QueriesOverTimeEntry,
  QueryTypeEntry,
  TopClientEntry,
  TopDomainEntry,
} from "~/server/logs/types";

export interface TimeRangeConfig {
  startTime: Date;
  interval: number;
}

export function getTimeRangeConfig(
  range: TimeRange,
  now = Date.now(),
): TimeRangeConfig {
  switch (range) {
    case "1h":
      return {
        startTime: new Date(now - 60 * 60 * 1000),
        interval: 5 * 60 * 1000,
      };
    case "24h":
      return {
        startTime: new Date(now - 24 * 60 * 60 * 1000),
        interval: 60 * 60 * 1000,
      };
    case "7d":
      return {
        startTime: new Date(now - 7 * 24 * 60 * 60 * 1000),
        interval: 6 * 60 * 60 * 1000,
      };
    case "30d":
      return {
        startTime: new Date(now - 30 * 24 * 60 * 60 * 1000),
        interval: 24 * 60 * 60 * 1000,
      };

    default:
      throw new Error(`Unexpected value: ${range satisfies never}`);
  }
}

export interface Counts {
  total: number;
  blocked: number;
  cached: number;
}

export function addCounts(target: Counts, value: Counts) {
  target.total += value.total;
  target.blocked += value.blocked;
  target.cached += value.cached;
}

// A fast Blocky clock can put queries beyond the chart. Count them in the latest bucket.
export function fillQueriesOverTime(
  counts: Iterable<readonly [time: number, counts: Counts]>,
  range: TimeRange,
  now: number,
): QueriesOverTimeEntry[] {
  const { startTime, interval } = getTimeRangeConfig(range, now);
  const bucketOf = (time: number) => Math.floor(time / interval) * interval;
  const buckets = new Map<number, QueriesOverTimeEntry>();
  for (
    let time = bucketOf(startTime.getTime());
    time <= now;
    time += interval
  ) {
    buckets.set(time, {
      time: new Date(time).toISOString(),
      total: 0,
      blocked: 0,
      cached: 0,
    });
  }
  for (const [time, value] of counts) {
    const bucket = buckets.get(bucketOf(Math.min(time, now)));
    if (bucket) {
      addCounts(bucket, value);
    }
  }
  return [...buckets.values()];
}

export function aggregateQueriesOverTime(
  entries: LogEntry[],
  range: TimeRange,
  now = Date.now(),
): QueriesOverTimeEntry[] {
  const since = getTimeRangeConfig(range, now).startTime.getTime();
  function* counts(): Generator<[number, Counts]> {
    for (const entry of entries) {
      const time = Date.parse(entry.requestTs ?? "");
      if (time >= since) {
        yield [
          time,
          {
            total: 1,
            blocked: entry.responseType === "BLOCKED" ? 1 : 0,
            cached: entry.responseType === "CACHED" ? 1 : 0,
          },
        ];
      }
    }
  }
  return fillQueriesOverTime(counts(), range, now);
}

export function aggregateTopDomains(
  entries: LogEntry[],
  limit: number,
  offset: number,
): { items: TopDomainEntry[]; totalCount: number } {
  const domainStats = new Map<string, { count: number; blocked: number }>();
  for (const entry of entries) {
    const domain = entry.questionName ?? "unknown";
    const stats = domainStats.get(domain) ?? { count: 0, blocked: 0 };
    stats.count += 1;
    if (entry.responseType === "BLOCKED") {
      stats.blocked += 1;
    }
    domainStats.set(domain, stats);
  }

  const totalQueriesCount = entries.length;
  const sortedDomains = Array.from(domainStats.entries()).sort(
    (a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]),
  );

  return {
    items: sortedDomains
      .slice(offset, offset + limit)
      .map(([domain, stats]) => ({
        domain,
        count: stats.count,
        blocked: stats.blocked,
        percentage:
          totalQueriesCount > 0 ? (stats.count / totalQueriesCount) * 100 : 0,
      })),
    totalCount: sortedDomains.length,
  };
}

export function aggregateTopClients(
  entries: LogEntry[],
  limit: number,
  offset: number,
): { items: TopClientEntry[]; totalCount: number } {
  const clientStats = new Map<string, { total: number; blocked: number }>();
  for (const entry of entries) {
    const client = entry.clientName ?? "unknown";
    const stats = clientStats.get(client) ?? { total: 0, blocked: 0 };
    stats.total += 1;
    if (entry.responseType === "BLOCKED") {
      stats.blocked += 1;
    }
    clientStats.set(client, stats);
  }

  const totalQueriesCount = entries.length;
  const sortedClients = Array.from(clientStats.entries()).sort(
    (a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0]),
  );

  return {
    items: sortedClients
      .slice(offset, offset + limit)
      .map(([client, stats]) => ({
        client,
        total: stats.total,
        blocked: stats.blocked,
        percentage:
          totalQueriesCount > 0 ? (stats.total / totalQueriesCount) * 100 : 0,
      })),
    totalCount: sortedClients.length,
  };
}

export function aggregateQueryTypes(entries: LogEntry[]): QueryTypeEntry[] {
  const typeCounts = new Map<string, number>();
  for (const entry of entries) {
    const type = entry.questionType ?? "unknown";
    typeCounts.set(type, (typeCounts.get(type) ?? 0) + 1);
  }

  const totalCount = entries.length;
  return Array.from(typeCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([type, count]) => ({
      type,
      count,
      percentage: totalCount > 0 ? (count / totalCount) * 100 : 0,
    }));
}
