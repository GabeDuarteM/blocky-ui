import type { LogEntry } from "~/server/logs/types";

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
