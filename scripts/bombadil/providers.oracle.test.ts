import {
  existsSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { providers, setupProvider } from "./providers";
import { batches, writeSqlRows } from "./providers-fixtures";

const history = fc.record({
  perClient: fc.boolean(),
  clients: fc.array(fc.integer({ min: 1, max: 40 }), {
    minLength: 1,
    maxLength: 50,
  }),
  start: fc.integer({ min: -50, max: 0 }),
});
const midnight = Date.UTC(2026, 0, 2);

oracleProperty({
  id: "provider-history",
  owns: [
    "scripts/bombadil/providers-fixtures.ts#writeCsv",
    "scripts/bombadil/providers-fixtures.ts#writeSqlRows",
  ],
  law: {
    statement:
      "Every generated query appears once in chronological order in the SQL import and the matching UTC day and client CSV, with its original millisecond timestamp and DNS fields.",
    authority:
      "The synthetic log_entries schema in dataset.ts and Blocky's query log file formats.",
    limits:
      "Generated rows with distinct timestamps, simple client names and no tabs or newlines.",
  },
  histories: {
    arbitrary: history,
    fixedSeeds: [1],
    runs: 16,
    bases: 2,
    fixed: [
      {
        name: "two clients in one file",
        history: { perClient: false, clients: [2, 1], start: 0 },
      },
      {
        name: "client crosses midnight",
        history: { perClient: true, clients: [2, 2, 1, 2], start: -1 },
      },
    ],
    states: ["split by client"],
    constructed: [
      {
        name: "interleaved clients",
        enters: ["split by client"],
        build: (input) => ({
          ...input,
          perClient: true,
          clients: [1, 2, 1, ...input.clients.slice(3)],
          start: 0,
        }),
      },
    ],
  },
  reached: ({ perClient, clients }) =>
    perClient && new Set(clients).size > 1 ? ["split by client"] : [],
  model: ({ perClient, clients, start }) => {
    const files: Record<string, string[]> = {};
    const sql = clients.map((id, i) => {
      const time = new Date(midnight + start + i).toISOString();
      const client = `client-${id}`;
      const file = `${time.slice(0, 10)}_${perClient ? client : "ALL"}.log`;
      const domain = `site-${i}.test`;
      const fields = [`192.0.2.${id}`, client, i, "BLOCKED (ads)"];
      files[file] ??= [];
      files[file].push(
        [
          time,
          ...fields,
          domain,
          "",
          "NXDOMAIN",
          "BLOCKED",
          "AAAA",
          "blocky-one",
        ].join("\t"),
      );
      return [
        time.slice(0, -1).replace("T", " "),
        ...fields,
        "BLOCKED",
        "AAAA",
        domain,
        "test",
        "",
        "NXDOMAIN",
        "blocky-one",
      ].join("\t");
    });
    return { sql, files, type: perClient ? "csv-client" : "csv" };
  },
  driver: async ({ perClient, clients, start }, observe) => {
    using temp = mkdtempDisposableSync(join(tmpdir(), "provider-history-"));
    const path = join(temp.path, "history.sqlite");
    using db = new DatabaseSync(path);
    db.exec(`CREATE TABLE log_entries (
      hostname, client_name, client_ip, duration_ms, request_ts, reason,
      response_type, question_name, question_type, response_code, effective_tldp, answer
    )`);
    const add = db.prepare(`INSERT INTO log_entries VALUES (
      'blocky-one', 'client-' || ?, '192.0.2.' || ?, ?, datetime(?, 'unixepoch','subsec'),
      'BLOCKED (ads)', 'BLOCKED', 'site-' || ? || '.test', 'AAAA', 'NXDOMAIN', 'test', ''
    )`);
    db.exec("BEGIN");
    for (const [i, id] of [...clients.entries()].reverse()) {
      add.run(
        BigInt(id),
        BigInt(id),
        BigInt(i),
        (midnight + start + i) / 1000,
        BigInt(i),
      );
    }
    db.exec("COMMIT");
    const lines = (file: string) =>
      readFileSync(file, "utf8").trimEnd().split("\n");
    try {
      const provider = providers.find(
        (name) => name === (perClient ? "csv-client" : "csv"),
      );
      if (!provider) {
        throw new Error("Missing CSV provider");
      }
      const args = await setupProvider({
        provider,
        database: path,
        directory: temp.path,
        runtime: "docker",
        start() {
          throw new Error("CSV requires no database server");
        },
      });
      const type = args
        .find((arg) => arg.startsWith("QUERY_LOG_TYPE="))
        ?.split("=")[1];
      const target = args
        .find((arg) => arg.startsWith("QUERY_LOG_TARGET="))
        ?.split("=")[1];
      const directory = args
        .find((arg) => arg.includes(`:${target}:`))
        ?.split(":")[0];
      if (!directory) {
        throw new Error("No CSV mount for the configured log target");
      }
      const files = Object.fromEntries(
        readdirSync(directory).map((name) => [
          name,
          lines(join(directory, name)),
        ]),
      );
      observe("history", {
        type,
        files,
        sql: lines(writeSqlRows(path, temp.path)),
      });
    } catch (error) {
      observe("history", String(error));
    }
  },
  check: (_, trace, expected) =>
    differs("history", "provider-history", trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "drop the import",
      law: "provider-history",
      history: { fixed: "client crosses midnight" },
      corrupt: (trace) =>
        trace.map((item) => ({ ...item, value: { files: {}, sql: [] } })),
    },
  ],
});

oracleProperty({
  id: "provider-stream",
  owns: ["scripts/bombadil/providers-fixtures.ts#batches"],
  law: {
    statement:
      "The fixture reader leaves missing input absent and streams existing rows in full uploads of 10,000 queries followed by any remainder. It never requests an empty upload.",
    authority:
      "Each batch becomes a VictoriaLogs upload and flush. Bound memory on large fixtures and avoid flushing once per row.",
    limits: "Synthetic fixtures ordered by unique timestamps.",
  },
  histories: {
    arbitrary: fc.integer({ min: -1, max: 10_005 }),
    fixedSeeds: [1],
    runs: 4,
    bases: 1,
    fixed: [
      { name: "missing file", history: -1 },
      { name: "empty table", history: 0 },
      { name: "full upload", history: 10_000 },
    ],
    states: ["partial final upload"],
    constructed: [
      {
        name: "full and partial upload",
        enters: ["partial final upload"],
        build: (n) => 10_001 + (Math.abs(n) % 5),
      },
    ],
  },
  reached: (n) => (n > 10_000 ? ["partial final upload"] : []),
  model: (n) =>
    n < 0
      ? { missing: true }
      : Array.from({ length: Math.ceil(n / 10_000) }, (_, i) =>
          Math.min(10_000, n - i * 10_000),
        ),
  driver: (n, observe) => {
    using temp = mkdtempDisposableSync(join(tmpdir(), "provider-stream-"));
    const path = join(temp.path, "history.sqlite");
    if (n >= 0) {
      using db = new DatabaseSync(path);
      db.exec(`CREATE TABLE log_entries AS WITH RECURSIVE seq(i) AS (
        SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<${n}
      ) SELECT i AS request_ts, '' AS client_ip, '' AS client_name, 0 AS duration_ms, '' AS reason,
        '' AS response_type, '' AS question_type, '' AS question_name, '' AS effective_tldp,
        '' AS answer, '' AS response_code, '' AS hostname FROM seq WHERE i<=${n}`);
    }
    try {
      observe(
        "uploads",
        Array.from(batches(path), (batch) => batch.length),
      );
    } catch {
      observe("uploads", { missing: !existsSync(path) });
    }
  },
  check: (_, trace, expected) =>
    differs("uploads", "provider-stream", trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "empty upload after a full one",
      law: "provider-stream",
      history: { fixed: "full upload" },
      corrupt: (trace) =>
        trace.map((item) => ({ ...item, value: [10_000, 0] })),
    },
  ],
});
