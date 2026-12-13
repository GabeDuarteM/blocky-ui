import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { Command } from "~/components/ui/command";
import { FilterSelect } from "./filter-select";

const previous = {
  domains: [{ domain: "example.test", count: 10 }],
  clients: [{ client: "client-1", count: 5 }],
};
const tag = /<[^>]+>/u;
const options = /role="option"/gu;
const searching = /role="status"[^>]*>Searching\.\.\.</u;
const onSelect = () => undefined;

oracleProperty({
  id: "chart-filter-options",
  owns: ["src/components/dashboard/filter-select.tsx#FilterSelect"],
  law: {
    statement:
      "A pending chart search shows placeholders, announces Searching... and offers no options. A settled search lists each matching domain and client with its count under a nonempty heading or reports no results.",
    authority:
      "useFilterSuggestions marks retained results as loading while the input differs from the debounced search. Query log filters withhold those results.",
    limits:
      "Rendered suggestions with counts below 1,000. Browser checks cover selection.",
  },
  histories: {
    arbitrary: fc.record({
      isLoading: fc.boolean(),
      domains: fc.subarray(previous.domains),
      clients: fc.subarray(previous.clients),
    }),
    fixedSeeds: [1],
    runs: 16,
    bases: 2,
    fixed: [
      {
        name: "typing client- before ArrowDown and Enter",
        history: { ...previous, isLoading: true },
      },
    ],
    states: ["ready with results"],
    constructed: [
      {
        name: "search has settled",
        enters: ["ready with results"],
        build: () => ({ ...previous, isLoading: false }),
      },
    ],
  },
  reached: ({ isLoading, domains, clients }) =>
    !isLoading && domains.length + clients.length > 0
      ? ["ready with results"]
      : [],
  model: ({ isLoading, domains, clients }) => ({
    options: isLoading ? 0 : domains.length + clients.length,
    text: isLoading
      ? ["Searching..."]
      : [
          ...(domains.length ? ["Domains"] : []),
          ...domains.flatMap(({ domain, count }) => [domain, String(count)]),
          ...(clients.length ? ["Clients"] : []),
          ...clients.flatMap(({ client, count }) => [client, String(count)]),
        ],
    searching: isLoading,
    placeholders: isLoading,
    busy: isLoading,
    empty: !isLoading && domains.length + clients.length === 0,
  }),
  driver: (suggestions, observe) => {
    try {
      const html = renderToStaticMarkup(
        <Command shouldFilter={false}>
          <FilterSelect
            value={null}
            suggestions={suggestions}
            onSelect={onSelect}
          />
        </Command>,
      );
      const optionCount = html.match(options)?.length ?? 0;
      observe("list", {
        options: optionCount,
        text: html
          .split(tag)
          .filter((value) => value && value !== "No results found."),
        searching: searching.test(html),
        placeholders: html.includes('data-slot="skeleton"'),
        busy: html.includes('aria-busy="true"'),
        empty: optionCount === 0 && html.includes("No results found."),
      });
    } catch (error) {
      observe("list", String(error));
    }
  },
  check: (_, trace, expected) =>
    differs("list", "chart-filter-options", trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "previous domain remains selectable",
      law: "chart-filter-options",
      history: { fixed: "typing client- before ArrowDown and Enter" },
      corrupt: (trace) =>
        trace.map((item) => ({
          ...item,
          value: {
            options: 1,
            text: ["Searching..."],
            searching: true,
            placeholders: true,
            busy: true,
            empty: false,
          },
        })),
    },
  ],
});
