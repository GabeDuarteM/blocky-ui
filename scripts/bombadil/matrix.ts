import {
  BLOCKY_DNS_RECORD_TYPES,
  BLOCKY_RESPONSE_TYPES,
} from "../../src/lib/constants.ts";

export const sizes = ["10", "20", "50", "100"];
export const reasons = ["All Reasons", ...BLOCKY_RESPONSE_TYPES];
export const types = ["All Types", ...BLOCKY_DNS_RECORD_TYPES];

export const combinations = reasons.flatMap((reason, i) =>
  (i % 2 ? types.toReversed() : types).map((type) => ({ reason, type })),
);

export function filterCase(mode: Search, reason: string, type: string) {
  return `logs / ${mode} / ${reason} / ${type}`;
}

export const searches = {
  all: "",
  domain: "example.test",
  client: "client-1",
  contains: "EXAMPLE.TEST",
};
export type Search = keyof typeof searches;
const modes = ["all", "domain", "client", "contains"] as const;
export const filterCases = modes.flatMap((mode) =>
  combinations.map(({ reason, type }) => filterCase(mode, reason, type)),
);
