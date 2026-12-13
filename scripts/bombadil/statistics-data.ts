import type { DatabaseSync } from "node:sqlite";
import { format } from "date-fns";
import {
  expectedChart,
  RANGES,
} from "../../src/server/logs/__tests__/chart-model.ts";
import type { Filter, Kind, Range } from "./statistics-cases.ts";

const timeLabels = {
  "1h": "HH:mm",
  "24h": "HH:mm",
  "7d": "EEE HH:mm",
  "30d": "MMM d",
};
const columns = { Domain: "question_name", Client: "client_name" };

function timestamp(ms: number) {
  return new Date(ms).toISOString().slice(0, -1).replace("T", " ");
}

export function chartData(
  db: DatabaseSync,
  now: number,
  range: Range,
  filter?: Filter,
) {
  const { length, bucket } = RANGES[range];
  const query = db.prepare(`
    SELECT count(*) AS total,
      count(*) FILTER (WHERE response_type = 'BLOCKED') AS blocked,
      count(*) FILTER (WHERE response_type = 'CACHED') AS cached
    FROM log_entries WHERE request_ts >= ? AND request_ts < ?
    ${filter ? `AND instr(lower(${columns[filter.kind]}), lower(?)) > 0` : ""}`);
  return expectedChart([], range, now).map(({ time }) => {
    const start = Date.parse(time);
    const counts = query.get(
      timestamp(Math.max(now - length, start)),
      timestamp(start + bucket),
      ...(filter ? [filter.value] : []),
    );
    return {
      time,
      label: format(start, timeLabels[range]),
      Total: Number(counts?.total),
      Blocked: Number(counts?.blocked),
      Cached: Number(counts?.cached),
    };
  });
}

export function rankings(
  db: DatabaseSync,
  now: number,
  range: Range,
  kind: Kind,
) {
  const rows = db
    .prepare(`
    SELECT coalesce(${columns[kind]}, 'unknown') AS name, count(*) AS total,
      count(*) FILTER (WHERE response_type = 'BLOCKED') AS blocked
    FROM log_entries WHERE request_ts >= ? GROUP BY name`)
    .all(timestamp(now - RANGES[range].length));
  function rank(field: "total" | "blocked") {
    const entries = rows
      .map((row) => ({
        name: String(row.name),
        count: Number(row[field]),
        blocked: Number(row.blocked),
      }))
      .filter((entry) => entry.count > 0)
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    return {
      entries,
      total: entries.reduce((sum, entry) => sum + entry.count, 0),
    };
  }
  return { All: rank("total"), Blocked: rank("blocked") };
}

export function formatNumber(value: number) {
  return value.toLocaleString("en-US");
}

export function compact(count: number) {
  if (count < 1000) {
    return formatNumber(count);
  }
  const millions = count >= 1_000_000;
  return (
    (count / (millions ? 1_000_000 : 1000)).toLocaleString("en-US", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }) + (millions ? "M" : "K")
  );
}

export function share(count: number, total: number) {
  return `${formatNumber(count)} (${((count / total) * 100).toFixed(1)}%)`;
}
