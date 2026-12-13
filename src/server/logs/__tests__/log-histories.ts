import fc from "fast-check";
import type { QueryLogFilters } from "~/server/logs/types";
import { DAY, HOUR, MINUTE, OFF_BOUNDARY, RANGE_NAMES } from "./chart-model";
import { BASE_NOW, BEFORE_MIDNIGHT } from "./oracle-providers";

const LETTERS = [
  "a",
  "A",
  "b",
  "s",
  "k",
  "K",
  "\u212A",
  "ß",
  "ä",
  "Ä",
  "ö",
  "Ö",
  "_",
  "%",
  "!",
  "\\",
  ".",
];
export const NON_ASCII = /[^\p{ASCII}]/u;
export const WILDCARDS = /[_%]/u;
export const RESPONSE_TYPES = ["RESOLVED", "BLOCKED", "CACHED", "CONDITIONAL"];
const QUESTION_TYPES = ["A", "AAAA", "HTTPS"];
const HOSTNAMES = ["h1", "h2"];
export const FILTER_KEYS = [
  "search",
  "domain",
  "client",
  "responseType",
  "questionType",
  "excludedHostnames",
] as const;
const CHART_FILTER_KEYS = ["domain", "client"] as const;

const text = (maxLength: number) =>
  fc.string({ unit: fc.constantFrom(...LETTERS), minLength: 1, maxLength });

const rowArbitrary = fc.record({
  clientIp: fc.constantFrom("10.0.0.1", "10.0.0.2", "10.0.0.3"),
  questionName: fc.option(text(4), { nil: null }),
  clientName: fc.option(text(3), { nil: null }),
  hostname: fc.option(fc.constantFrom(...HOSTNAMES), { nil: null }),
  responseType: fc.constantFrom(...RESPONSE_TYPES),
  questionType: fc.constantFrom(...QUESTION_TYPES),
  durationMs: fc.option(fc.nat({ max: 999 }), { nil: null }),
  reason: fc.constantFrom("RESOLVED", "BLOCKED (ads)", "CACHED"),
  answer: fc.option(text(3), { nil: null }),
  responseCode: fc.constantFrom("NOERROR", "NXDOMAIN"),
  effectiveTldp: fc.option(text(3), { nil: null }),
  ageIndex: fc.nat({ max: 5 }),
});

const partArbitrary = fc.oneof(
  fc.record({ text: text(3) }),
  fc.record({
    row: fc.nat({ max: 23 }),
    from: fc.nat({ max: 3 }),
    length: fc.integer({ min: 1, max: 3 }),
    upper: fc.boolean(),
  }),
);
const wholeArbitrary = fc.oneof(
  fc.record({ text: text(4) }),
  fc.record({ row: fc.nat({ max: 23 }), upper: fc.boolean() }),
);

export const historyArbitrary = fc.record({
  clock: fc.constantFrom(
    0,
    OFF_BOUNDARY,
    -1,
    2 * MINUTE,
    "before midnight" as const,
  ),
  agesMs: fc.array(
    fc.oneof(
      fc.integer({ min: -2 * HOUR, max: 2 * HOUR }),
      fc.integer({ min: 0, max: 2 * DAY }),
      fc.integer({ min: 0, max: 32 * DAY }),
    ),
    { minLength: 1, maxLength: 6 },
  ),
  rows: fc.array(rowArbitrary, { maxLength: 24 }),
  filtersOn: fc.subarray([...FILTER_KEYS], { maxLength: 2 }),
  filterValues: fc.record({
    search: partArbitrary,
    domain: wholeArbitrary,
    client: partArbitrary,
    responseType: fc.constantFrom(...RESPONSE_TYPES),
    questionType: fc.constantFrom(...QUESTION_TYPES),
    excludedHostnames: fc.subarray(HOSTNAMES, { minLength: 1 }),
  }),
  offset: fc.nat({ max: 26 }),
  limit: fc.nat({ max: 8 }),
  range: fc.constantFrom(...RANGE_NAMES),
  chartOn: fc.subarray([...CHART_FILTER_KEYS]),
  chartValues: fc.record({ domain: partArbitrary, client: partArbitrary }),
});

export type ArbitraryValue<T> = T extends fc.Arbitrary<infer V> ? V : never;
export type History = ArbitraryValue<typeof historyArbitrary>;
export type GeneratedRow = ArbitraryValue<typeof rowArbitrary>;
type Part = ArbitraryValue<typeof partArbitrary>;
type Whole = ArbitraryValue<typeof wholeArbitrary>;

export interface PlanRow extends Omit<GeneratedRow, "ageIndex"> {
  id: number;
  requestTs: string;
}

export interface Plan {
  now: number;
  rows: PlanRow[];
  filters: QueryLogFilters;
  offset: number;
  limit: number;
  range: (typeof RANGE_NAMES)[number];
  chart: { domain?: string; client?: string; excludedHostnames?: string[] };
}

type TextField = "questionName" | "clientName";

function cased(value: string, upper: boolean) {
  return upper ? value.toUpperCase() : value;
}

function resolvePart(part: Part, rows: GeneratedRow[], field: TextField) {
  if ("text" in part) {
    return part.text;
  }
  const value = rows[part.row % Math.max(1, rows.length)]?.[field] ?? "a";
  const from = part.from % value.length;
  return cased(value.slice(from, from + part.length), part.upper);
}

function resolveWhole(whole: Whole, rows: GeneratedRow[]) {
  if ("text" in whole) {
    return whole.text;
  }
  const value = rows[whole.row % Math.max(1, rows.length)]?.questionName;
  return cased(value ?? "a", whole.upper);
}

export function resolve(history: History): Plan {
  const now =
    history.clock === "before midnight"
      ? BEFORE_MIDNIGHT
      : BASE_NOW + history.clock;
  const on = new Set<string>(history.filtersOn);
  const chartOn = new Set<string>(history.chartOn);
  const values = history.filterValues;
  const excludedHostnames = on.has("excludedHostnames")
    ? values.excludedHostnames
    : undefined;
  const pick = <T>(key: string, value: () => T) =>
    on.has(key) ? value() : undefined;
  const pickChart = (key: string, value: () => string) =>
    chartOn.has(key) ? value() : undefined;

  return {
    now,
    rows: history.rows.map(({ ageIndex, ...row }, id) => ({
      ...row,
      id: id + 1,
      requestTs: new Date(
        now - (history.agesMs[ageIndex % history.agesMs.length] ?? 0),
      ).toISOString(),
    })),
    filters: {
      search: pick("search", () =>
        resolvePart(values.search, history.rows, "questionName"),
      ),
      domain: pick("domain", () => resolveWhole(values.domain, history.rows)),
      client: pick("client", () =>
        resolvePart(values.client, history.rows, "clientName"),
      ),
      responseType: pick("responseType", () => values.responseType),
      questionType: pick("questionType", () => values.questionType),
      excludedHostnames,
    },
    offset: history.offset,
    limit: history.limit,
    range: history.range,
    chart: {
      domain: pickChart("domain", () =>
        resolvePart(history.chartValues.domain, history.rows, "questionName"),
      ),
      client: pickChart("client", () =>
        resolvePart(history.chartValues.client, history.rows, "clientName"),
      ),
      excludedHostnames,
    },
  };
}

export const lower = (value: string) => value.toLowerCase();
export const contains = (value: string | null, part: string | undefined) =>
  part === undefined || (value !== null && lower(value).includes(lower(part)));
export const kept = (row: PlanRow, excludedHostnames: string[] | undefined) =>
  row.hostname === null || !(excludedHostnames ?? []).includes(row.hostname);

export const BASE_ROW: GeneratedRow = {
  clientIp: "10.0.0.1",
  questionName: "a",
  clientName: null,
  hostname: null,
  responseType: "RESOLVED",
  questionType: "A",
  durationMs: null,
  reason: "RESOLVED",
  answer: null,
  responseCode: "NOERROR",
  effectiveTldp: null,
  ageIndex: 0,
};

export const BASE_HISTORY: History = {
  clock: 0,
  range: "1h",
  agesMs: [0],
  rows: [BASE_ROW],
  chartOn: [],
  chartValues: { domain: { text: "a" }, client: { text: "a" } },
  filtersOn: [],
  filterValues: {
    search: { text: "a" },
    domain: { text: "a" },
    client: { text: "a" },
    questionType: "A",
    responseType: "RESOLVED",
    excludedHostnames: ["h1"],
  },
  offset: 0,
  limit: 4,
};

export const kelvinHistory: History = {
  ...BASE_HISTORY,
  rows: ["\u212A", "K", "k", "a"].map((letter) => ({
    ...BASE_ROW,
    questionName: `${letter}.b`,
    clientName: `a${letter}`,
  })),
  filtersOn: ["domain", "client"],
  filterValues: {
    ...BASE_HISTORY.filterValues,
    domain: { text: "k.b" },
    client: { text: "ak" },
  },
  chartOn: ["domain", "client"],
  chartValues: { domain: { text: "K." }, client: { text: "ak" } },
};

export const wildcardRows = (base: History): History => ({
  ...base,
  agesMs: [HOUR / 2],
  rows: [
    { ...BASE_ROW, questionName: "a_b", clientName: "a%" },
    { ...BASE_ROW, questionName: "aab", clientName: "ab" },
  ],
  filtersOn: ["search", "client"],
  filterValues: {
    ...base.filterValues,
    search: { text: "_" },
    client: { text: "%" },
  },
  offset: 0,
  limit: 8,
  range: "24h",
  chartOn: ["domain", "client"],
  chartValues: { domain: { text: "_" }, client: { text: "%" } },
});
