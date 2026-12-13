import type { LogEntry, QueryLogFilters } from "~/server/logs/types";

export const FILTER_KEYS = [
  "search",
  "domain",
  "client",
  "responseType",
  "questionType",
  "excludedHostnames",
] as const;

const lower = (value: string) => value.toLowerCase();
export const contains = (value: string | null, part: string | undefined) =>
  part === undefined || (value !== null && lower(value).includes(lower(part)));
export const kept = (
  row: Pick<LogEntry, "hostname">,
  excludedHostnames: string[] | undefined,
) => row.hostname === null || !(excludedHostnames ?? []).includes(row.hostname);

type FilteredRow = Pick<
  LogEntry,
  "questionName" | "clientName" | "hostname" | "responseType" | "questionType"
>;

export type FilterKey = (typeof FILTER_KEYS)[number];

export const FILTER_RULES = {
  search: (row, filters) => contains(row.questionName, filters.search),
  domain: (row, filters) =>
    filters.domain === undefined ||
    (row.questionName !== null &&
      lower(row.questionName) === lower(filters.domain)),
  client: (row, filters) => contains(row.clientName, filters.client),
  responseType: (row, filters) =>
    filters.responseType === undefined ||
    row.responseType === filters.responseType,
  questionType: (row, filters) =>
    filters.questionType === undefined ||
    row.questionType === filters.questionType,
  excludedHostnames: (row, filters) => kept(row, filters.excludedHostnames),
} satisfies Record<
  FilterKey,
  (row: FilteredRow, filters: QueryLogFilters) => boolean
>;

export function matchesLogFilters(
  row: FilteredRow,
  filters: QueryLogFilters,
  skip?: FilterKey,
) {
  return FILTER_KEYS.every(
    (key) => key === skip || FILTER_RULES[key](row, filters),
  );
}
