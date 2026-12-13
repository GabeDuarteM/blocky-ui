import { rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";
import { CsvClientLogProvider } from "~/server/logs/csv/client-provider";
import { CsvLogProvider } from "~/server/logs/csv/provider";
import * as csvUtils from "~/server/logs/csv/utils";
import { DAY, expectedChart, MINUTE } from "./chart-model";
import { entryToCsvLine, formatDate, makeEntry, setupCsv } from "./setup";

const now = new Date(2026, 8, 19, 0, 2).getTime();
const olderDays = [DAY, 2 * DAY, 30 * DAY];
const file = (age: number) => `${formatDate(new Date(now - age))}_ALL.log`;
const entry = (age: number) =>
  makeEntry({ requestTs: new Date(now - age).toISOString() });

const arbitrary = fc.record({
  size: fc.integer({ min: 1, max: 320 }),
  offset: fc.nat({ max: 300 }),
  limit: fc.integer({ min: 1, max: 20 }),
  minutes: fc.integer({ min: 1, max: 60 }),
});

oracleProperty({
  id: "csv-retained-days",
  owns: [
    "src/server/logs/csv/provider.ts#CsvLogProvider.getQueryLogRows",
    "src/server/logs/csv/provider.ts#CsvLogProvider.getQueryLogCount",
    "src/server/logs/csv/provider.ts#CsvLogProvider.getQueriesOverTime",
  ],
  law: {
    statement:
      "Dated files replace the legacy log. Pages cover every retained entry. Concurrent charts share scans, and moving the cutoff within a day only requires rescanning that day.",
    authority:
      "Blocky CSV file selection and the dashboard's retained-history scan budget.",
    limits:
      "One client, distinct timestamps, unchanged files after the first page. Only the single-file provider reads an undated legacy log.",
  },
  histories: {
    arbitrary,
    fixedSeeds: [1],
    runs: 8,
    bases: 2,
    fixed: [
      {
        name: "single-file page across row 256",
        history: { size: 300, offset: 250, limit: 10, minutes: 1 },
      },
      {
        name: "rolling cutoff on four retained days",
        history: { size: 1, offset: 0, limit: 1, minutes: 1 },
      },
    ],
    states: ["page crosses 256"],
    constructed: [
      {
        name: "deep page",
        enters: ["page crosses 256"],
        build: (base) => ({ ...base, size: 300, offset: 250, limit: 10 }),
      },
    ],
  },
  resolve: ({ size, offset, limit, minutes }) => ({
    today: Array.from({ length: size }, (_, i) => entry(i)),
    older: olderDays.map(entry),
    offset,
    limit,
    later: now + minutes * MINUTE,
  }),
  reached: ({ today, offset, limit }) =>
    today.length > 256 && offset < 256 && offset + limit > 256
      ? ["page crosses 256"]
      : [],
  model: ({ today, older, offset, limit, later }) => {
    const rows = [...today, ...older];
    const first = expectedChart(rows, "30d", now);
    const expected = {
      page: rows.slice(offset, offset + limit),
      charts: [first, first],
      scans: 4,
      later: expectedChart(rows, "30d", later),
      rescanned: [file(30 * DAY)],
    };
    return [
      { legacy: 1, ...expected },
      { legacy: 0, ...expected },
    ];
  },
  driver: async ({ today, offset, limit, later }, observe) => {
    const clock = vi.spyOn(Date, "now");
    const scans = vi.spyOn(csvUtils, "scanEntries");
    async function read(Provider: typeof CsvClientLogProvider) {
      clock.mockReturnValue(now);
      const { directory } = setupCsv([entry(0)]);
      const provider = new Provider({ directory });
      try {
        const legacy = await provider.getQueryLogCount({});
        await Promise.all([
          writeFile(
            join(directory, file(0)),
            `${today.map(entryToCsvLine).join("\n")}\n`,
          ),
          ...olderDays.map((age) =>
            writeFile(
              join(directory, file(age)),
              `${entryToCsvLine(entry(age))}\n`,
            ),
          ),
        ]);
        const page = await provider.getQueryLogRows({ offset, limit });
        const chart = () => provider.getQueriesOverTime({ range: "30d" });
        scans.mockClear();
        const charts = await Promise.all([chart(), chart()]);
        const count = scans.mock.calls.length;
        scans.mockClear();
        clock.mockReturnValue(later);
        const next = await chart();
        observe("history", {
          legacy,
          page,
          charts,
          scans: count,
          later: next,
          rescanned: scans.mock.calls.map(([path]) => basename(path)),
        });
      } finally {
        await rm(directory, { force: true, recursive: true });
      }
    }
    try {
      await read(CsvLogProvider);
      await read(CsvClientLogProvider);
    } finally {
      scans.mockRestore();
      clock.mockRestore();
    }
  },
  check: (_, trace, model) =>
    differs(
      "history",
      "csv-retained-days",
      trace.map((item) => item.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "missing provider history",
      law: "csv-retained-days",
      history: { fixed: "rolling cutoff on four retained days" },
      corrupt: (trace) => trace.slice(1),
    },
  ],
});
