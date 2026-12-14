import type { RANGES } from "../../src/server/logs/__tests__/chart-model.ts";

export type Range = keyof typeof RANGES;
export type Kind = "Domain" | "Client";
export type Tab = "All" | "Blocked";
export interface Filter {
  kind: Kind;
  value: string;
}

export const series = ["Total", "Blocked", "Cached"] as const;
type Series = (typeof series)[number];

const toggleSteps = [
  ["Total", ["Blocked", "Cached"]],
  ["Cached", ["Blocked"]],
  ["Blocked", ["Blocked"]],
  ["Total", ["Total", "Blocked"]],
  ["Blocked", ["Total"]],
  ["Cached", ["Total", "Cached"]],
  ["Total", ["Cached"]],
  ["Blocked", ["Blocked", "Cached"]],
  ["Total", series],
] as const satisfies readonly (readonly [Series, readonly Series[]])[];

export const ranges = ["24h", "1h", "7d", "30d"] as const;
const rowCounts = [5, 10, 25, 50] as const;

export function chartStates(range: Range, exhaustive: boolean) {
  const filters: (Filter | undefined)[] = [undefined];
  if (exhaustive || range === "24h") {
    filters.push(
      {
        kind: "Domain",
        value: range === "1h" ? "blocked.test" : "example.test",
      },
      { kind: "Client", value: "client-1" },
    );
  }
  return filters.map((filter) => ({
    filter,
    toggles: exhaustive || range === "1h" ? toggleSteps : [],
  }));
}

export function rankingStates(range: Range, exhaustive: boolean) {
  const sizes = exhaustive || range === "24h" ? rowCounts : [5];
  return sizes.map((size) => ({
    size,
    includeBlocked: exhaustive || size === 5,
  }));
}

export function chartCase(
  range: Range,
  filter: Filter | undefined,
  visible: readonly Series[],
) {
  const selection = filter ? `${filter.kind} ${filter.value}` : "All";
  return `chart / ${range} / ${selection} / ${visible.join(" + ")}`;
}

export function rankingCase(range: Range, kind: Kind, size: number, tab: Tab) {
  return `Top ${kind}s / ${range} / ${size} / ${tab}`;
}

export function statisticsCases(exhaustive: boolean) {
  const cases = new Set<string>();
  for (const range of ranges) {
    for (const { filter, toggles } of chartStates(range, exhaustive)) {
      cases.add(chartCase(range, filter, series));
      for (const [, visible] of toggles) {
        cases.add(chartCase(range, filter, visible));
      }
    }
    for (const { size, includeBlocked } of rankingStates(range, exhaustive)) {
      for (const kind of ["Domain", "Client"] as const) {
        cases.add(rankingCase(range, kind, size, "All"));
        if (includeBlocked) {
          cases.add(rankingCase(range, kind, size, "Blocked"));
        }
      }
    }
  }
  return cases;
}
