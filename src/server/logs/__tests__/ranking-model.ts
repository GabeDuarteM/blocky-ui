import type { LogEntry } from "~/server/logs/types";
import { RANGES } from "./chart-model";

export function groups(
  rows: LogEntry[],
  field: "questionName" | "clientName" | "questionType",
) {
  const byName = Map.groupBy(rows, (row) => row[field] ?? "unknown");
  return Array.from(byName, ([name, items]) => ({
    name,
    count: items.length,
    blocked: items.filter((row) => row.responseType === "BLOCKED").length,
    percentage: (items.length / rows.length) * 100,
  })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export const inRange = <T extends LogEntry>(
  entries: T[],
  range: keyof typeof RANGES,
  now: number,
) =>
  entries.filter(
    (entry) => Date.parse(entry.requestTs ?? "") >= now - RANGES[range].length,
  );

export const queryTypes = (entries: LogEntry[]) =>
  groups(entries, "questionType").map(({ name, count, percentage }) => ({
    type: name,
    count,
    percentage,
  }));

export const searchNames = <T extends { name: string }>(
  items: T[],
  query: string,
  limit: number,
) =>
  items
    .filter(({ name }) => name.toLowerCase().includes(query.toLowerCase()))
    .slice(0, limit);

export const newestFirst = (entries: LogEntry[]) =>
  entries.toSorted((a, b) =>
    (b.requestTs ?? "").localeCompare(a.requestTs ?? ""),
  );
