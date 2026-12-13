import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { entryToCsvLine } from "../../src/server/logs/__tests__/setup";
import { databaseRecord } from "../log-data/record";

export function* batches(database: string) {
  using db = new DatabaseSync(database, { readOnly: true });
  const rows = db.prepare(`
    SELECT request_ts, client_ip, client_name, duration_ms, reason,
      response_type, question_type, question_name, effective_tldp,
      answer, response_code, hostname
    FROM log_entries ORDER BY request_ts
  `);
  let batch: ReturnType<typeof rows.all> = [];
  for (const row of rows.iterate()) {
    batch.push(row);
    if (batch.length === 10_000) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length) {
    yield batch;
  }
}

export function writeCsv(
  database: string,
  directory: string,
  perClient: boolean,
) {
  const logs = join(directory, "logs");
  mkdirSync(logs);
  for (const batch of batches(database)) {
    const groups = Map.groupBy(
      batch.map((row) => databaseRecord(row)),
      (row) => {
        const client = perClient
          ? encodeURIComponent(row.clientName ?? "unknown")
          : "ALL";
        return `${row.requestTs.slice(0, 10)}_${client}.log`;
      },
    );
    for (const [file, entries] of groups) {
      appendFileSync(
        join(logs, file),
        `${entries.map(entryToCsvLine).join("\n")}\n`,
      );
    }
  }
  return logs;
}

export function writeSqlRows(database: string, directory: string) {
  const file = join(directory, "queries.tsv");
  for (const batch of batches(database)) {
    appendFileSync(
      file,
      batch.map((row) => `${Object.values(row).join("\t")}\n`).join(""),
    );
  }
  return file;
}
