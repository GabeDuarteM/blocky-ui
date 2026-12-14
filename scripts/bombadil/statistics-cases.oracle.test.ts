import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { statisticsCases } from "./statistics-cases";

function expected(exhaustive: boolean) {
  const names: string[] = [];
  const all = "Total + Blocked + Cached";
  const legends = [
    all,
    "Total",
    "Blocked",
    "Cached",
    "Total + Blocked",
    "Total + Cached",
    "Blocked + Cached",
  ];
  for (const range of ["1h", "24h", "7d", "30d"]) {
    const domain = range === "1h" ? "blocked.test" : "example.test";
    const filters = ["All", `Domain ${domain}`, "Client client-1"];
    for (const filter of filters) {
      if (!exhaustive && filter !== "All" && range !== "24h") {
        continue;
      }
      for (const visible of exhaustive || range === "1h" ? legends : [all]) {
        names.push(`chart / ${range} / ${filter} / ${visible}`);
      }
    }
    for (const list of ["Top Clients", "Top Domains"]) {
      for (const tab of ["All", "Blocked"]) {
        for (const size of [5, 10, 25, 50]) {
          if (exhaustive || size === 5 || (range === "24h" && tab === "All")) {
            names.push(`${list} / ${range} / ${size} / ${tab}`);
          }
        }
      }
    }
  }
  return names.sort();
}

oracleProperty({
  id: "statistics-coverage",
  owns: ["scripts/bombadil/statistics-cases.ts#statisticsCases"],
  law: {
    statement:
      "The exhaustive inventory names every range, chart filter and nonempty set of series, plus every ranking list, size and tab. Default runs sample every dimension and retain every range.",
    authority:
      "Dashboard chart legend, time ranges, filter choices and top-list controls in ChartsSection.",
    limits:
      "The two campaign modes and the synthetic fixture's domains and clients.",
  },
  histories: {
    arbitrary: fc.boolean(),
    fixedSeeds: [1],
    runs: 4,
    bases: 1,
    fixed: [
      { name: "desktop and mobile defaults", history: false },
      { name: "all filters and series", history: true },
    ],
    states: ["exhaustive"],
    constructed: [
      {
        name: "include filtered legends",
        enters: ["exhaustive"],
        build: () => true,
      },
    ],
  },
  reached: (exhaustive) => (exhaustive ? ["exhaustive"] : []),
  model: expected,
  driver: (exhaustive, observe) => {
    try {
      observe("cases", [...statisticsCases(exhaustive)].sort());
    } catch (error) {
      observe("cases", String(error));
    }
  },
  check: (_, trace, wanted) =>
    differs("cases", "statistics-coverage", trace[0]?.value, wanted) ?? pass,
  calibrations: [
    {
      name: "a filter is missing",
      law: "statistics-coverage",
      history: { fixed: "all filters and series" },
      corrupt: (trace) =>
        trace.map((item) => ({
          ...item,
          value: Array.isArray(item.value) ? item.value.slice(1) : item.value,
        })),
    },
  ],
});
