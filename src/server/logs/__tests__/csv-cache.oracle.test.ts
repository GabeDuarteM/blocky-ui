import {
  appendFile,
  lstat,
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";
import { CsvClientLogProvider } from "~/server/logs/csv/client-provider";
import { CsvLogProvider } from "~/server/logs/csv/provider";
import type { LogEntry, LogProvider } from "~/server/logs/types";
import type { ArbitraryValue } from "~/test/oracles";
import { recordErrors } from "~/test/oracles";
import { DAY, expectedChart, RANGES } from "./chart-model";
import { matchesLogFilters } from "./filter-model";
import { groups, inRange, newestFirst, queryTypes } from "./ranking-model";
import { entryToCsvLine, formatDate, makeEntry } from "./setup";

const now = new Date(2026, 11, 2, 12).getTime();
const midnight = new Date(2026, 11, 3).getTime();
const RANGE = "7d";
const RANGE_DAYS = 7;
const LOG_IDS = [
  "today",
  "yesterday",
  "dayBefore",
  "rangeStart",
  "beforeRange",
  "undated",
  "invalidDate",
] as const;
const logFile = (name: string, age: number, end?: number) => ({
  name,
  age,
  end,
});
const datedLog = (age: number) => {
  const day = new Date(now - age * DAY);
  const end = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  return logFile(`${formatDate(day)}_ALL.log`, age, end.getTime());
};
const undatedLog = (name: string) => logFile(name, 0);
const LOGS = {
  today: datedLog(0),
  yesterday: datedLog(1),
  dayBefore: datedLog(2),
  rangeStart: datedLog(RANGE_DAYS),
  beforeRange: datedLog(RANGE_DAYS + 2),
  undated: undatedLog("querylog.log"),
  invalidDate: undatedLog("2026-02-30_ALL.log"),
} satisfies Record<(typeof LOG_IDS)[number], ReturnType<typeof logFile>>;
const names = (keep: (log: ReturnType<typeof logFile>) => boolean) =>
  Object.values(LOGS).flatMap((log) => (keep(log) ? [log.name] : []));
const DATED = names(({ end }) => end !== undefined);
const UNDATED = names(({ end }) => end === undefined);
const datedLogsAt = (clock: number) => {
  const start = clock - RANGES[RANGE].length;
  return {
    current: names(({ end }) => end !== undefined && end > start),
    expired: names(({ end }) => end !== undefined && end <= start),
  };
};
const OLD_AGE = 10;
const CLIENTS = ["Laptop", "phone", "tv"];
const QUESTION_TYPES = ["A", "AAAA", "HTTPS"];
const FILTERS = {
  search: { search: "SITE-1" },
  blocked: { responseType: "BLOCKED" },
  client: { client: "LAP" },
  domain: { domain: "SITE-1.test" },
  scoped: { excludedHostnames: ["host-1"] },
};

const rows = (minLength: number, maxLength: number) =>
  fc.array(
    fc.record({
      site: fc.nat({ max: 2 }),
      client: fc.nat({ max: 2 }),
      response: fc.constantFrom("RESOLVED", "BLOCKED", "CACHED"),
      old: fc.boolean(),
    }),
    { minLength, maxLength },
  );
const file = fc.constantFrom(...LOG_IDS);
const operation = fc.oneof(
  {
    arbitrary: fc.record({
      kind: fc.constant("append"),
      file,
      rows: rows(1, 3),
    }),
    weight: 4,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("replace"),
      file,
      rows: rows(0, 3),
    }),
    weight: 4,
  },
  {
    arbitrary: fc.record({
      kind: fc.constantFrom("rotate", "truncate", "remove", "vanish"),
      file,
    }),
    weight: 4,
  },
  { arbitrary: fc.record({ kind: fc.constant("loop"), file }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("midnight") }), weight: 1 },
);
const history = fc.array(operation, { minLength: 1, maxLength: 10 });
type History = ArbitraryValue<typeof history>;
const withoutLoops = (steps: History) =>
  steps.filter(({ kind }) => kind !== "loop");

type FileStep = { name: string } & (
  | { kind: "append" | "replace"; rows: LogEntry[] }
  | { kind: "rotate" | "truncate" | "remove" | "vanish" | "loop" }
);
type Step = FileStep | { kind: "midnight" };

function resolve(operations: History) {
  let sequence = 0;
  const current = new Map<string, number[]>();
  return operations.map((step): Step => {
    if (step.kind === "midnight") {
      return step;
    }
    const log = LOGS[step.file];
    const { name } = log;
    if (!("rows" in step)) {
      current.delete(name);
      return { kind: step.kind, name };
    }
    const kept = step.kind === "replace" ? (current.get(name) ?? []) : [];
    const numbered = step.rows.map((fields, index) => {
      const reused = kept[index];
      if (reused !== undefined) {
        return { ...fields, id: reused };
      }
      sequence += 1;
      return { ...fields, id: sequence };
    });
    const ids = numbered.map(({ id }) => id);
    current.set(
      name,
      step.kind === "replace" ? ids : [...(current.get(name) ?? []), ...ids],
    );
    return {
      kind: step.kind,
      name,
      rows: numbered.map(({ site, client, response, old, id }) => {
        const age = old && log.end === undefined ? OLD_AGE : log.age;
        const time = new Date(now - age * DAY);
        time.setHours(age === RANGE_DAYS && !old ? 12 : 1, 0, id - 1);
        return makeEntry({
          requestTs: time.toISOString(),
          clientIp: `10.0.0.${id}`,
          clientName: CLIENTS[client] ?? null,
          hostname: `host-${client}`,
          questionName: `site-${site}.test`,
          questionType: QUESTION_TYPES[site] ?? "A",
          responseType: response,
        });
      }),
    };
  });
}
type Plan = ReturnType<typeof resolve>;

interface Log {
  rows: LogEntry[];
  modified: number;
  unreadable?: true;
}

function clocks(plan: Plan) {
  let clock = now;
  return plan.map((step) => {
    if (step.kind === "midnight") {
      clock = midnight;
    }
    return clock;
  });
}

function directories(plan: Plan) {
  const files = new Map<string, Log>();
  return plan.map((step, index) => {
    if (step.kind === "midnight") {
      return new Map(files);
    }
    const current = files.get(step.name);
    if (step.kind === "append") {
      files.set(step.name, {
        rows: [...(current?.rows ?? []), ...step.rows],
        modified: index,
      });
    } else if (step.kind === "replace") {
      files.set(step.name, { rows: step.rows, modified: index });
    } else if (step.kind === "truncate") {
      files.set(step.name, { rows: [], modified: index });
    } else if (step.kind === "loop") {
      files.set(step.name, { rows: [], modified: index, unreadable: true });
    } else if (step.kind === "rotate" && current) {
      files.set(`${step.name}.1`, current);
      files.delete(step.name);
    } else {
      files.delete(step.name);
    }
    return new Map(files);
  });
}

function readLogs(
  files: Map<string, Log>,
  perClient: boolean,
  listed = DATED,
  expired: string[] = [],
) {
  const dated = listed.filter((name) => files.has(name));
  if (dated.length > 0 || perClient) {
    return dated;
  }
  const readable = (name: string) => {
    const log = files.get(name);
    return log !== undefined && !log.unreadable;
  };
  if (expired.some(readable)) {
    return [];
  }
  const [newest] = UNDATED.flatMap((name) => {
    const log = files.get(name);
    return log ? [{ name, modified: log.modified }] : [];
  }).sort((a, b) => b.modified - a.modified);
  return newest ? [newest.name] : [];
}

const visible = (...args: Parameters<typeof readLogs>) =>
  readLogs(...args).flatMap((name) => args[0].get(name)?.rows ?? []);

const unreadable = (
  files: Map<string, Log>,
  perClient: boolean,
  listed = DATED,
) =>
  [...files].some(
    ([name, log]) =>
      log.unreadable &&
      (listed.includes(name) || (!perClient && UNDATED.includes(name))),
  );

function expected(files: Map<string, Log>, perClient: boolean, clock: number) {
  const { current, expired } = datedLogsAt(clock);
  const entries = visible(files, perClient);
  const ranged = visible(files, perClient, current, expired);
  const all = (value: unknown) =>
    unreadable(files, perClient) ? LOOP_ERROR : value;
  const inRangeOnly = (value: unknown) =>
    unreadable(files, perClient, current) ? LOOP_ERROR : value;
  const newest = newestFirst(entries);
  const recent = inRange(ranged, RANGE, clock);
  const matching = (filters: (typeof FILTERS)[keyof typeof FILTERS]) =>
    newest.filter((entry) => matchesLogFilters(entry, filters));
  return {
    logs: all({ items: newest, totalCount: entries.length }),
    page: all(newest.slice(2, 5)),
    search: all(matching(FILTERS.search)),
    blockedRows: all(matching(FILTERS.blocked)),
    blocked: all(matching(FILTERS.blocked).length),
    client: all(matching(FILTERS.client).length),
    domain: all(matching(FILTERS.domain).length),
    scoped: all(matching(FILTERS.scoped).length),
    domains: inRangeOnly(groups(recent, "questionName")),
    clients: inRangeOnly(groups(recent, "clientName")),
    types: inRangeOnly(queryTypes(recent)),
    chart: inRangeOnly(expectedChart(ranged, RANGE, clock)),
  };
}

async function read(provider: LogProvider) {
  const all = { offset: 0, limit: 300 };
  const settle = <T>(
    promise: Promise<T>,
    view: (value: T) => unknown = (value) => value,
  ) => promise.then(view, errorCode);
  const calls = {
    logs: settle(provider.getQueryLogs(all)),
    page: settle(provider.getQueryLogRows({ offset: 2, limit: 3 })),
    search: settle(provider.getQueryLogRows({ ...all, ...FILTERS.search })),
    blockedRows: settle(
      provider.getQueryLogRows({ ...all, ...FILTERS.blocked }),
    ),
    blocked: settle(provider.getQueryLogCount(FILTERS.blocked), Number),
    client: settle(provider.getQueryLogCount(FILTERS.client), Number),
    domain: settle(provider.getQueryLogCount(FILTERS.domain), Number),
    scoped: settle(provider.getQueryLogCount(FILTERS.scoped), Number),
    domains: settle(
      provider.getTopDomains({ range: RANGE, offset: 0, filter: "all" }),
      ({ items }) =>
        items.map(({ domain: name, ...item }) => ({ name, ...item })),
    ),
    clients: settle(
      provider.getTopClients({ range: RANGE, offset: 0, filter: "all" }),
      ({ items }) =>
        items.map(({ client: name, total, ...item }) => ({
          name,
          count: total,
          ...item,
        })),
    ),
    types: settle(provider.getQueryTypesBreakdown(RANGE)),
    chart: settle(
      provider.getQueriesOverTime({ range: RANGE }),
      (chart) => chart,
    ),
  };
  return Object.fromEntries(
    await Promise.all(
      Object.entries(calls).map(async ([name, value]) => [name, await value]),
    ),
  );
}

async function apply(directory: string, step: FileStep, index: number) {
  const path = join(directory, step.name);
  const link = await lstat(path).catch(() => undefined);
  if (link?.isSymbolicLink() && step.kind !== "rotate") {
    await rm(path);
  }
  const csv = (entries: LogEntry[]) =>
    entries.map((entry) => `${entryToCsvLine(entry)}\n`).join("");
  switch (step.kind) {
    case "append":
      await appendFile(path, csv(step.rows));
      break;
    case "replace":
      await writeFile(`${path}.next`, csv(step.rows));
      await rename(`${path}.next`, path);
      break;
    case "truncate":
      await writeFile(path, "");
      break;
    case "rotate":
      if (link) {
        await rename(path, `${path}.1`);
      }
      return;
    case "remove":
      await rm(path, { force: true });
      return;
    case "vanish":
      await rm(path, { force: true });
      await symlink(join(directory, "missing"), path);
      return;
    case "loop":
      await rm(path, { force: true });
      await symlink(step.name, path);
      return;
    default:
      throw new Error(`Unexpected value: ${step satisfies never}`);
  }
  const modified = (now + index * SUB_SECOND_WRITE_GAP_MS) / 1000;
  await utimes(path, modified, modified);
}

const SUB_SECOND_WRITE_GAP_MS = 10;
const LOOP_ERROR = { error: "ELOOP" };

const errorCode = (error: unknown) => ({
  error: error instanceof Error && "code" in error ? error.code : String(error),
});

const row = { site: 0, client: 0, response: "RESOLVED", old: false } as const;

const regression: History = [
  { kind: "append", file: "yesterday", rows: [row] },
  {
    kind: "append",
    file: "dayBefore",
    rows: [{ ...row, site: 1, response: "BLOCKED" }],
  },
  { kind: "replace", file: "yesterday", rows: [{ ...row, site: 2 }] },
  { kind: "truncate", file: "yesterday" },
  { kind: "remove", file: "dayBefore" },
];

oracleProperty({
  id: "csv-cache",
  owns: [
    "src/server/logs/csv/files.ts#listCsvFiles",
    "src/server/logs/csv/reader.ts#createCsvReader",
  ],
  law: {
    statement:
      "After any sequence of appends, rotations, truncations, replacements, deletions and midnights, a long-lived CSV provider answers query logs, filtered rows, counts, rankings, query types and charts exactly as a fresh read of the directory would, including when its path traverses a symlink before '..'. Dated logs name real days, and a range reads the dated logs whose day ends after the range starts. The single-file provider reads the newest undated log only while no dated log exists, a log whose file is gone is skipped, and a file that cannot be opened fails every read that lists it until it is replaced or removed.",
    authority:
      "Blocky writes and prunes CSV query logs while BlockyUI keeps running, and the dashboard reflects the files as they are now.",
    limits:
      "Writes finish before each read. Replacement renames a complete file into place, and each row has its own timestamp. Rows in dated logs fall on that log's day.",
  },
  histories: {
    arbitrary: history,
    fixedSeeds: [1],
    runs: 25,
    bases: 2,
    fixed: [
      {
        name: "same filename across a linked directory and its lexical parent",
        history: [
          { kind: "append", file: "today", rows: [row] },
          { kind: "append", file: "yesterday", rows: [row] },
        ],
      },
      {
        name: "replacement, truncation and retention deletion",
        history: regression,
      },
      {
        name: "replacement of the same size",
        history: [
          {
            kind: "append",
            file: "yesterday",
            rows: [row, { ...row, site: 1 }],
          },
          {
            kind: "replace",
            file: "yesterday",
            rows: [{ ...row, site: 1 }, row],
          },
        ],
      },
      {
        name: "logs around the start of the range",
        history: [
          {
            kind: "append",
            file: "rangeStart",
            rows: [row, { ...row, old: true }],
          },
          { kind: "append", file: "beforeRange", rows: [{ ...row, site: 1 }] },
          { kind: "append", file: "today", rows: [{ ...row, client: 1 }] },
        ],
      },
      {
        name: "undated log beside a dated log from before the range",
        history: [
          { kind: "append", file: "undated", rows: [row] },
          { kind: "append", file: "beforeRange", rows: [row] },
        ],
      },
      {
        name: "expired log that cannot be opened",
        history: [
          { kind: "append", file: "undated", rows: [row] },
          { kind: "loop", file: "beforeRange" },
          { kind: "append", file: "today", rows: [{ ...row, site: 1 }] },
        ],
      },
      {
        name: "range starting where a dated log ends",
        history: [
          { kind: "append", file: "undated", rows: [row] },
          { kind: "append", file: "rangeStart", rows: [{ ...row, site: 1 }] },
          { kind: "midnight" },
        ],
      },
      {
        name: "log that cannot be opened ends where the range starts",
        history: [
          { kind: "loop", file: "rangeStart" },
          { kind: "append", file: "today", rows: [row] },
          { kind: "midnight" },
        ],
      },
      {
        name: "late rows for yesterday",
        history: [
          { kind: "append", file: "yesterday", rows: [row] },
          { kind: "append", file: "today", rows: [row] },
          {
            kind: "append",
            file: "yesterday",
            rows: [{ ...row, site: 1, response: "BLOCKED" }],
          },
        ],
      },
    ],
    states: [
      "cached file changed",
      "rotated name reused",
      "empty dated log hides undated",
      "undated returns",
      "newer undated log",
      "row past the range",
      "file vanished",
      "unreadable file",
    ],
    constructed: [
      {
        name: "rotated name reused",
        enters: ["cached file changed", "rotated name reused"],
        build: (base): History => [
          ...withoutLoops(base.slice(0, 6)),
          { kind: "append", file: "today", rows: [row] },
          { kind: "rotate", file: "today" },
          {
            kind: "append",
            file: "today",
            rows: [{ ...row, site: 1, response: "BLOCKED" }],
          },
          { kind: "append", file: "today", rows: [{ ...row, site: 2 }] },
        ],
      },
      {
        name: "undated log comes and goes",
        enters: ["empty dated log hides undated", "undated returns"],
        build: (base): History => [
          ...base.slice(0, 2),
          { kind: "remove", file: "today" },
          { kind: "remove", file: "yesterday" },
          { kind: "remove", file: "rangeStart" },
          { kind: "remove", file: "beforeRange" },
          { kind: "remove", file: "invalidDate" },
          {
            kind: "append",
            file: "undated",
            rows: [{ ...row, response: "BLOCKED" }],
          },
          { kind: "truncate", file: "dayBefore" },
          { kind: "remove", file: "dayBefore" },
        ],
      },
      {
        name: "newer undated log",
        enters: ["newer undated log", "row past the range"],
        build: (base): History => [
          ...base.slice(0, 2),
          { kind: "remove", file: "today" },
          { kind: "remove", file: "yesterday" },
          { kind: "remove", file: "dayBefore" },
          { kind: "remove", file: "rangeStart" },
          { kind: "remove", file: "beforeRange" },
          {
            kind: "append",
            file: "undated",
            rows: [row, { ...row, old: true }],
          },
          {
            kind: "append",
            file: "invalidDate",
            rows: [{ ...row, client: 1, response: "CACHED", old: true }],
          },
          { kind: "append", file: "undated", rows: [{ ...row, site: 1 }] },
        ],
      },
      {
        name: "file vanished",
        enters: ["file vanished"],
        build: (base): History => [
          ...withoutLoops(base.slice(0, 7)),
          { kind: "append", file: "yesterday", rows: [row] },
          { kind: "append", file: "dayBefore", rows: [{ ...row, client: 2 }] },
          { kind: "vanish", file: "yesterday" },
        ],
      },
      {
        name: "unreadable file",
        enters: ["unreadable file"],
        build: (base): History => [
          ...base.slice(0, 5),
          { kind: "append", file: "yesterday", rows: [row] },
          { kind: "loop", file: "undated" },
          { kind: "loop", file: "today" },
          { kind: "append", file: "today", rows: [{ ...row, site: 1 }] },
          { kind: "remove", file: "undated" },
        ],
      },
    ],
  },
  resolve,
  reached: (plan) => {
    const states = new Set<string>();
    const after = directories(plan);
    const time = clocks(plan);
    const rotatedWhileRead = new Set<string>();
    plan.forEach((step, index) => {
      const before = after[index - 1];
      const files = after[index];
      if (!files || step.kind === "midnight") {
        return;
      }
      if (unreadable(files, false)) {
        states.add("unreadable file");
        return;
      }
      const reads = (logs: Map<string, Log>) =>
        [false, true].some((perClient) =>
          readLogs(logs, perClient).includes(step.name),
        );
      const readable = before && !unreadable(before, false);
      const cached = readable && reads(before);
      const previous = before?.get(step.name);
      if (cached && step.kind === "rotate") {
        rotatedWhileRead.add(step.name);
      }
      if (
        cached &&
        previous?.rows.length &&
        step.kind !== "remove" &&
        step.kind !== "rotate" &&
        step.kind !== "vanish"
      ) {
        states.add("cached file changed");
      }
      if (
        readable &&
        rotatedWhileRead.has(step.name) &&
        before.has(`${step.name}.1`) &&
        !before.has(step.name) &&
        reads(files)
      ) {
        states.add("rotated name reused");
      }
      if (cached && step.kind === "vanish" && previous?.rows.length) {
        states.add("file vanished");
      }
      const undated = UNDATED.filter((name) => files.get(name)?.rows.length);
      const dated = DATED.filter((name) => files.has(name));
      if (
        undated.length > 0 &&
        dated.length > 0 &&
        visible(files, false).length === 0
      ) {
        states.add("empty dated log hides undated");
      }
      if (
        undated.length > 0 &&
        dated.length === 0 &&
        DATED.some((name) => before?.has(name))
      ) {
        states.add("undated returns");
      }
      if (undated.length > 1 && dated.length === 0) {
        states.add("newer undated log");
      }
      const start = (time[index] ?? now) - RANGES[RANGE].length;
      const shown = visible(files, false);
      if (shown.some((entry) => Date.parse(entry.requestTs ?? "") < start)) {
        states.add("row past the range");
      }
    });
    return [...states];
  },
  model: (plan) => {
    const time = clocks(plan);
    return directories(plan).map((files, index) => {
      const clock = time[index] ?? now;
      return {
        single: expected(files, false, clock),
        client: expected(files, true, clock),
      };
    });
  },
  driver: recordErrors(async (plan, observe) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const root = await mkdtemp(join(tmpdir(), "csv-cache-"));
    try {
      const storage = join(root, "storage");
      const nested = join(storage, "nested");
      await mkdir(nested, { recursive: true });
      await symlink(nested, join(root, "link"), "junction");
      await writeFile(join(root, LOGS.today.name), "");
      const directory =
        process.platform === "win32" ? storage : `${root}/link/..`;
      const single = new CsvLogProvider({ directory });
      const client = new CsvClientLogProvider({ directory });
      for (const [index, step] of plan.entries()) {
        if (step.kind === "midnight") {
          clock.mockReturnValue(midnight);
        } else {
          // biome-ignore lint/performance/noAwaitInLoops: Each step changes the directory before the same providers read it again.
          await apply(storage, step, index);
        }
        observe("step", {
          single: await read(single),
          client: await read(client),
        });
      }
    } finally {
      clock.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  }),
  check: (_, trace, model) =>
    differs(
      "step",
      "csv-cache",
      trace.map((item) => item.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "stale count after truncation",
      law: "csv-cache",
      history: { fixed: "replacement, truncation and retention deletion" },
      corrupt: (trace) =>
        trace.map((item, index) =>
          index === 3 ? { ...item, value: trace[2]?.value } : item,
        ),
    },
  ],
});
