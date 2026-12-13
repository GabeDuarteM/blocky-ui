import type { DatabaseSync } from "node:sqlite";
import {
  BLOCKY_DNS_RECORD_TYPES,
  BLOCKY_RESPONSE_TYPES,
} from "../../src/lib/constants.ts";

export const selectors = [
  "Showing",
  "Blocking targets",
  "Operation targets",
  "Query targets",
] as const;
export const sizes = ["10", "20", "50", "100"];
export const reasons = ["All Reasons", ...BLOCKY_RESPONSE_TYPES];
export const types = ["All Types", ...BLOCKY_DNS_RECORD_TYPES];

export const combinations = reasons.flatMap((reason, i) =>
  (i % 2 ? types.toReversed() : types).map((type) => ({ reason, type })),
);

export function filterCase(mode: Search, reason: string, type: string) {
  return `logs / ${mode} / ${reason} / ${type}`;
}

const domain = "example.test";
export const searches = {
  all: "",
  domain,
  client: "client-1",
  contains: domain.toUpperCase(),
};
export type Search = keyof typeof searches;
export const modes = ["all", "domain", "client", "contains"] as const;
export const filterCases = modes.flatMap((mode) =>
  combinations.map(({ reason, type }) => filterCase(mode, reason, type)),
);

export function supportsScale(db: DatabaseSync) {
  const recent = db
    .prepare(`
    SELECT question_name FROM log_entries
    WHERE request_ts >= datetime((SELECT max(request_ts) FROM log_entries), '-1 day', 'subsec')
    ORDER BY request_ts DESC LIMIT 100
  `)
    .all();
  return (
    recent.length === 100 && recent.some((row) => row.question_name === domain)
  );
}
