import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { sql } from "drizzle-orm";
import { drizzle as drizzleSqlite } from "drizzle-orm/better-sqlite3";
import { drizzle as drizzlePg } from "drizzle-orm/postgres-js";
import ky from "ky";
import type { Connection } from "mysql2/promise";
import { createConnection } from "mysql2/promise";
import type { Sql } from "postgres";
import postgres from "postgres";

import { CsvClientLogProvider } from "~/server/logs/csv/client-provider";
import { CsvLogProvider } from "~/server/logs/csv/provider";
import { MySQLLogProvider } from "~/server/logs/mysql/provider";
import { PostgreSQLLogProvider } from "~/server/logs/postgres/provider";
import { logEntries as pgLogEntries } from "~/server/logs/postgres/schema";
import { SQLiteLogProvider } from "~/server/logs/sqlite/provider";
import { logEntries as sqliteLogEntries } from "~/server/logs/sqlite/schema";
import type { LogEntry } from "~/server/logs/types";

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS log_entries (
    id INT AUTO_INCREMENT NOT NULL PRIMARY KEY,
    request_ts DATETIME(3) NULL,
    client_ip LONGTEXT NULL,
    client_name VARCHAR(191) NULL,
    duration_ms BIGINT NULL,
    reason LONGTEXT NULL,
    response_type VARCHAR(191) NULL,
    question_type LONGTEXT NULL,
    question_name LONGTEXT NULL,
    effective_tldp LONGTEXT NULL,
    answer LONGTEXT NULL,
    response_code LONGTEXT NULL,
    hostname LONGTEXT NULL,
    INDEX idx_log_entries_request_ts (request_ts),
    INDEX idx_log_entries_client_name (client_name),
    INDEX idx_log_entries_response_type (response_type)
  )
`;

const INSERT_SQL = `
  INSERT INTO log_entries
    (id, request_ts, client_ip, client_name, duration_ms, reason, response_type,
     question_type, question_name, effective_tldp, answer, response_code, hostname)
  VALUES ?
`;

export function formatDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// Field order matches csv/utils.ts parseLogLine. effectiveTldp and id are
// excluded to match Blocky's actual CSV output format.
export function entryToCsvLine(entry: LogEntry): string {
  const fields = [
    entry.requestTs ?? "",
    entry.clientIp ?? "",
    entry.clientName ?? "",
    entry.durationMs === null ? "" : String(entry.durationMs),
    entry.reason ?? "",
    entry.questionName ?? "",
    entry.answer ?? "",
    entry.responseCode ?? "",
    entry.responseType ?? "",
    entry.questionType ?? "",
    entry.hostname ?? "",
  ];
  return fields.join("\t");
}

export function makeEntry(overrides: Partial<LogEntry> = {}): LogEntry {
  return {
    requestTs: new Date(Date.now() - 60_000).toISOString(),
    clientIp: "10.0.0.1",
    clientName: "test-client",
    durationMs: 5,
    reason: "RESOLVED",
    questionName: "test-domain.com",
    answer: "1.2.3.4",
    responseCode: "NOERROR",
    responseType: "RESOLVED",
    questionType: "A",
    hostname: "test",
    effectiveTldp: null,
    id: null,
    ...overrides,
  };
}

function isoToMysqlDatetime(iso: string): string {
  return iso.replace("T", " ").replace("Z", "");
}

function isoToSqliteDatetime(iso: string): string {
  return isoToMysqlDatetime(iso);
}

function entryToDatabaseValues(
  entry: LogEntry,
  formatRequestTs: (requestTs: string) => string = (requestTs) => requestTs,
) {
  return {
    requestTs: entry.requestTs ? formatRequestTs(entry.requestTs) : null,
    clientIp: entry.clientIp,
    clientName: entry.clientName,
    durationMs: entry.durationMs,
    reason: entry.reason,
    responseType: entry.responseType,
    questionType: entry.questionType,
    questionName: entry.questionName,
    effectiveTldp: entry.effectiveTldp,
    answer: entry.answer,
    responseCode: entry.responseCode,
    hostname: entry.hostname,
  };
}

// Field order must match INSERT_SQL column order exactly
function entryToMysqlRow(entry: LogEntry, id: number) {
  return [
    id,
    entry.requestTs ? isoToMysqlDatetime(entry.requestTs) : null,
    entry.clientIp ?? null,
    entry.clientName ?? null,
    entry.durationMs ?? null,
    entry.reason ?? null,
    entry.responseType ?? null,
    entry.questionType ?? null,
    entry.questionName ?? null,
    entry.effectiveTldp ?? null,
    entry.answer ?? null,
    entry.responseCode ?? null,
    entry.hostname ?? null,
  ];
}

export async function seedMysql(connection: Connection, entries: LogEntry[]) {
  await connection.execute(CREATE_TABLE_SQL);
  await connection.execute("DELETE FROM log_entries");
  for (let offset = 0; offset < entries.length; offset += 1000) {
    const rows = entries
      .slice(offset, offset + 1000)
      .map((entry, index) => entryToMysqlRow(entry, offset + index + 1));
    // biome-ignore lint/performance/noAwaitInLoops: Limit seed writes to one batch in flight.
    await connection.query(INSERT_SQL, [rows]);
  }
}

export async function setupMysql(entries: LogEntry[], password = "test") {
  const { startMysql } = await import("./containers");
  const { container, target } = await startMysql(password);
  try {
    const connection = await createConnection({
      uri: target,
      allowPublicKeyRetrieval: true,
    });
    try {
      await seedMysql(connection, entries);
    } finally {
      await connection.end();
    }
    // Clears MySQL 8's password cache, so the provider's first login needs the
    // server's RSA key like it does after a real MySQL restart.
    await container.executeQuery("FLUSH PRIVILEGES", [], true);
    return { provider: new MySQLLogProvider({ target }), container };
  } catch (error) {
    await container.stop();
    throw error;
  }
}

export async function seedPostgres(conn: Sql, entries: LogEntry[]) {
  const db = drizzlePg(conn);
  await db.execute(sql`
      CREATE TABLE IF NOT EXISTS log_entries (
        request_ts TIMESTAMPTZ NOT NULL,
        client_ip TEXT NULL,
        client_name TEXT NULL,
        duration_ms BIGINT NULL,
        reason TEXT NULL,
        response_type TEXT NULL,
        question_type TEXT NULL,
        question_name TEXT NULL,
        effective_tldp TEXT NULL,
        answer TEXT NULL,
        response_code TEXT NULL,
        hostname TEXT NULL
      )
    `);
  await db.delete(pgLogEntries);
  if (entries.length > 0) {
    await db
      .insert(pgLogEntries)
      .values(entries.map((entry) => entryToDatabaseValues(entry)));
  }
}

export async function setupPostgres(entries: LogEntry[], password = "test") {
  const { startPostgres } = await import("./containers");
  const { container, target } = await startPostgres(password);
  try {
    const conn = postgres(target);
    try {
      await seedPostgres(conn, entries);
    } finally {
      await conn.end();
    }
    return { provider: new PostgreSQLLogProvider({ target }), container };
  } catch (error) {
    await container.stop();
    throw error;
  }
}

export function setupSqlite(entries: LogEntry[]): {
  provider: SQLiteLogProvider;
  filePath: string;
  directory: string;
} {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-test-"));
  const filePath = path.join(directory, "query-log.db");
  const dbFile = new Database(filePath);
  const db = drizzleSqlite(dbFile);

  try {
    db.run(sql`
      CREATE TABLE IF NOT EXISTS log_entries (
        request_ts datetime NOT NULL,
        client_ip TEXT NULL,
        client_name TEXT NULL,
        duration_ms INTEGER NULL,
        reason TEXT NULL,
        response_type TEXT NULL,
        question_type TEXT NULL,
        question_name TEXT NULL,
        effective_tldp TEXT NULL,
        answer TEXT NULL,
        response_code TEXT NULL,
        hostname TEXT NULL
      )
    `);
    db.run(
      sql`CREATE INDEX IF NOT EXISTS idx_log_entries_request_ts ON log_entries (request_ts)`,
    );
    db.run(
      sql`CREATE INDEX IF NOT EXISTS idx_log_entries_client_name ON log_entries (client_name)`,
    );
    db.run(
      sql`CREATE INDEX IF NOT EXISTS idx_log_entries_response_type ON log_entries (response_type)`,
    );

    db.run(
      sql`CREATE INDEX idx_lower_question_name ON log_entries (lower(question_name))`,
    );
    if (entries.length > 0) {
      db.insert(sqliteLogEntries)
        .values(
          entries.map((entry) =>
            entryToDatabaseValues(entry, isoToSqliteDatetime),
          ),
        )
        .run();
    }
  } finally {
    dbFile.close();
  }

  const provider = new SQLiteLogProvider({ filePath });
  return { provider, filePath, directory };
}

export function setupCsv(entries: LogEntry[]): {
  provider: CsvLogProvider;
  directory: string;
} {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "csv-test-"));
  const chronological = [...entries].reverse();
  const lines = chronological.map(entryToCsvLine);
  fs.writeFileSync(path.join(directory, "test.log"), lines.join("\n"));

  const provider = new CsvLogProvider({ directory });
  return { provider, directory };
}

export function setupCsvClient(entries: LogEntry[]): {
  provider: CsvClientLogProvider;
  directory: string;
} {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "csv-client-test-"));
  const grouped = new Map<string, LogEntry[]>();
  for (const entry of entries) {
    const date = formatDate(new Date(entry.requestTs ?? Date.now()));
    const clientKey = `${date}_${entry.clientName ?? "unknown"}`;
    const existing = grouped.get(clientKey) ?? [];
    existing.push(entry);
    grouped.set(clientKey, existing);
  }

  for (const [clientName, clientEntries] of grouped) {
    const fileName = `${clientName}.log`;
    const chronological = [...clientEntries].reverse();
    const lines = chronological.map(entryToCsvLine);
    fs.writeFileSync(path.join(directory, fileName), lines.join("\n"));
  }

  const provider = new CsvClientLogProvider({ directory });
  return { provider, directory };
}

export async function seedVictoriaLogs(url: string, entries: LogEntry[]) {
  if (!entries.length) {
    return;
  }
  const lines = entries.map((entry) =>
    JSON.stringify({
      _time: entry.requestTs ?? new Date().toISOString(),
      _msg: "seed",
      prefix: "queryLog",
      client_ip: entry.clientIp ?? "",
      client_names: entry.clientName ?? "",
      duration_ms: entry.durationMs === null ? "" : String(entry.durationMs),
      response_reason: entry.reason ?? "",
      instance: entry.hostname ?? "",
      question_name: entry.questionName ?? "",
      answer: entry.answer ?? "",
      response_code: entry.responseCode ?? "",
      response_type: entry.responseType ?? "",
      question_type: entry.questionType ?? "",
    }),
  );

  await ky.post(`${url}/insert/jsonline`, {
    body: lines.join("\n"),
    headers: { "Content-Type": "application/stream+json" },
  });
  await ky.get(`${url}/internal/force_flush`);
}
