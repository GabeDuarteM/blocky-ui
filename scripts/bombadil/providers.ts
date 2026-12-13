import { execFileSync, spawnSync } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { seedVictoriaLogs } from "../../src/server/logs/__tests__/setup";
import { databaseRecord } from "../log-data/record";
import { batches, writeCsv, writeSqlRows } from "./providers-fixtures";

export const providers = [
  "sqlite",
  "postgres",
  "mysql",
  "csv",
  "csv-client",
  "victorialogs",
] as const;
export type Provider = (typeof providers)[number];

interface Setup {
  provider: Provider;
  start: (...args: string[]) => string;
  runtime: string;
  database: string;
  directory: string;
}

const fixture = "/fixture.sqlite";

async function startSql({
  start,
  runtime,
  provider,
  directory,
  database,
}: Setup) {
  const file = writeSqlRows(database, directory);
  const mysql = provider === "mysql";
  const path = mysql ? "/var/lib/mysql-files/queries.tsv" : "/queries.tsv";
  const id = start(
    "--network-alias",
    "history",
    "-v",
    `${file}:${path}:ro,z`,
    ...(mysql
      ? [
          "-e",
          "MYSQL_ROOT_PASSWORD=test",
          "--user",
          "mysql",
          "-e",
          "MYSQL_DATABASE=blocky",
          "-e",
          "MYSQL_USER=blocky",
          "-e",
          "MYSQL_PASSWORD=test",
          "mysql:8.0",
        ]
      : [
          "-e",
          "POSTGRES_USER=blocky",
          "-e",
          "POSTGRES_PASSWORD=test",
          "postgres:16",
        ]),
  );
  const client = mysql
    ? ["mysql", "-h127.0.0.1", "-uroot", "blocky", "-e"]
    : [
        "psql",
        "-h",
        "127.0.0.1",
        "-U",
        "blocky",
        "-v",
        "ON_ERROR_STOP=1",
        "-c",
      ];
  const command = [
    "exec",
    "-e",
    mysql ? "MYSQL_PWD=test" : "PGPASSWORD=test",
    id,
    ...client,
  ];
  // Both images start a temporary server on a Unix socket during initialization.
  const deadline = Date.now() + 120_000;
  while (spawnSync(runtime, [...command, "SELECT 1"]).status !== 0) {
    if (Date.now() >= deadline) {
      execFileSync(runtime, ["logs", id], { stdio: "inherit" });
      throw new Error(`${provider} did not accept TCP connections`);
    }
    // biome-ignore lint/performance/noAwaitInLoops: Wait for the previous connection attempt before retrying.
    await setTimeout(500);
  }
  const load = mysql
    ? `LOAD DATA INFILE '${path}' INTO TABLE log_entries;
       ALTER TABLE log_entries ADD id INT AUTO_INCREMENT PRIMARY KEY;`
    : `COPY log_entries FROM '${path}';`;
  execFileSync(runtime, [
    ...command,
    `
    CREATE TABLE log_entries (
      request_ts ${mysql ? "DATETIME(3)" : "TIMESTAMPTZ"} NOT NULL,
      client_ip TEXT, client_name VARCHAR(191), duration_ms BIGINT, reason TEXT,
      response_type VARCHAR(191), question_type TEXT, question_name TEXT,
      effective_tldp TEXT, answer TEXT, response_code TEXT, hostname TEXT
    );
    ${load}
    CREATE INDEX idx_log_entries_request_ts ON log_entries (request_ts);
    CREATE INDEX idx_log_entries_client_name ON log_entries (client_name);
    CREATE INDEX idx_log_entries_response_type ON log_entries (response_type);
  `,
  ]);
  const protocol = mysql ? "mysql" : "postgresql";
  return [
    "-e",
    `QUERY_LOG_TYPE=${protocol}`,
    "-e",
    `QUERY_LOG_TARGET=${protocol}://blocky:test@history/blocky`,
  ];
}

async function startVictoriaLogs({ start, runtime, database }: Setup) {
  const id = start(
    "--network-alias",
    "history",
    "-p",
    "127.0.0.1::9428",
    "victoriametrics/victoria-logs:v1.48.0",
    "-retentionPeriod=365d",
  );
  const host = execFileSync(runtime, ["port", id, "9428/tcp"], {
    encoding: "utf8",
  }).trim();
  const url = `http://${host}`;
  execFileSync("curl", [
    "-fsS",
    "--noproxy",
    "*",
    "--retry",
    "30",
    "--retry-all-errors",
    "--retry-delay",
    "1",
    "--max-time",
    "5",
    url,
  ]);
  for (const batch of batches(database)) {
    // biome-ignore lint/performance/noAwaitInLoops: Keep only one batch in flight.
    await seedVictoriaLogs(
      url,
      batch.map((row) => databaseRecord(row)),
    );
  }
  return [
    "-e",
    "QUERY_LOG_TYPE=console",
    "-e",
    "QUERY_LOG_TARGET=http://history:9428",
    "-e",
    "QUERY_LOG_CONSOLE_PROVIDER=victorialogs",
  ];
}

function source(options: Setup) {
  const { provider, database, directory } = options;
  switch (provider) {
    case "sqlite":
      return [
        "-e",
        "QUERY_LOG_TYPE=sqlite",
        "-e",
        `QUERY_LOG_TARGET=${fixture}`,
      ];
    case "csv":
    case "csv-client": {
      const logs = writeCsv(database, directory, provider === "csv-client");
      return [
        "-v",
        `${logs}:/history:ro,z`,
        "-e",
        `QUERY_LOG_TYPE=${provider}`,
        "-e",
        "QUERY_LOG_TARGET=/history",
      ];
    }
    case "victorialogs":
      return startVictoriaLogs(options);
    case "mysql":
    case "postgres":
      return startSql(options);
    default:
      throw new Error(`Unknown provider ${provider satisfies never}`);
  }
}

export async function setupProvider(options: Setup) {
  return [
    "--mount",
    `type=bind,source=${options.database},target=${fixture},readonly`,
    "-e",
    `BOMBADIL_DATABASE=${fixture}`,
    ...(await source(options)),
  ];
}
