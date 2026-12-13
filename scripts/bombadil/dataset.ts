import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempDisposableSync,
} from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";

const batchSize = 50_000;
const secondsIn30Days = 30 * 24 * 60 * 60;

async function generate(path: string, rows: number) {
  using db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = OFF;
    PRAGMA synchronous = OFF;
    CREATE TABLE log_entries (
      request_ts DATETIME NOT NULL,
      client_ip TEXT,
      client_name TEXT,
      duration_ms INTEGER,
      reason TEXT,
      response_type TEXT,
      question_type TEXT,
      question_name TEXT,
      effective_tldp TEXT,
      answer TEXT,
      response_code TEXT,
      hostname TEXT
    );
    CREATE INDEX idx_log_entries_request_ts ON log_entries (request_ts);
    CREATE INDEX idx_log_entries_client_name ON log_entries (client_name);
    CREATE INDEX idx_log_entries_response_type ON log_entries (response_type);
  `);

  const insert = db.prepare(`
    WITH RECURSIVE sequence(n) AS (
      SELECT $first
      UNION ALL SELECT n - 1 FROM sequence WHERE n > $last
    ), queries AS (
      SELECT n, n % 40 + 1 AS client,
        CASE
          WHEN n % 101 < 18 THEN 'BLOCKED'
          WHEN n % 101 < 52 THEN 'CACHED'
          WHEN n % 101 < 94 THEN 'RESOLVED'
          WHEN n % 101 = 94 THEN 'REBIND'
          WHEN n % 101 = 95 THEN 'CONDITIONAL'
          WHEN n % 101 = 96 THEN 'CUSTOMDNS'
          WHEN n % 101 = 97 THEN 'HOSTSFILE'
          WHEN n % 101 = 98 THEN 'SPECIAL'
          WHEN n % 101 = 99 THEN 'FILTERED'
          ELSE 'NOTFQDN' END AS response,
        CASE WHEN n % 17 = 0 THEN 'TXT'
             WHEN n % 17 = 1 THEN 'MX'
             WHEN n % 17 = 2 THEN 'CNAME'
             WHEN n % 17 < 8 THEN 'AAAA'
             ELSE 'A' END AS record
      FROM sequence
    )
    INSERT INTO log_entries
    SELECT datetime($latest - n * $spacing, 'unixepoch', 'subsec'),
      '192.0.2.' || client, 'client-' || client,
      CASE WHEN response = 'RESOLVED' THEN 5 + n % 97 ELSE n % 3 END,
      CASE response WHEN 'BLOCKED' THEN 'BLOCKED (ads)'
                    WHEN 'RESOLVED' THEN 'RESOLVED (cloudflare)'
                    ELSE response END,
      response, record,
      CASE WHEN response = 'BLOCKED' THEN 'blocked.test'
           WHEN n = 2 THEN 'rare.example.test'
           WHEN (n / 41) % 5 = 0 THEN 'example.test'
           WHEN (n / 41) % 5 = 1 THEN 'news.example.test'
           ELSE 'site-' || (n % 24997) || '.example.test' END,
      CASE WHEN response = 'BLOCKED' THEN 'blocked.test' ELSE 'example.test' END,
      CASE WHEN response = 'BLOCKED' THEN ''
           WHEN record = 'AAAA' THEN 'AAAA (2001:db8::1)'
           WHEN record = 'MX' THEN 'MX (10 mail.example.test.)'
           WHEN record = 'CNAME' THEN 'CNAME (alias.example.test.)'
           WHEN record = 'TXT' THEN 'TXT (sample)'
           ELSE 'A (192.0.2.1)' END,
      CASE WHEN response = 'BLOCKED' THEN 'NXDOMAIN' ELSE 'NOERROR' END,
      CASE WHEN n % 23 < 12 THEN 'blocky-one' ELSE 'blocky-two' END
    FROM queries
  `);
  const latest = Date.now() / 1000;
  for (let remaining = rows; remaining > 0; remaining -= batchSize) {
    // biome-ignore lint/performance/noAwaitInLoops: Deliver termination signals between synchronous SQLite batches.
    await setImmediate();
    const last = Math.max(0, remaining - batchSize);
    insert.run({
      first: BigInt(remaining - 1),
      last: BigInt(last),
      latest,
      spacing: secondsIn30Days / rows,
    });
    if ((rows - last) % 1_000_000 === 0 || last === 0) {
      console.error(`Generated ${rows - last}/${rows} DNS queries`);
    }
  }
}

async function dataset(directory: string, rows: number) {
  if (!Number.isSafeInteger(rows) || rows < 1) {
    throw new RangeError("Expected a positive integer row count");
  }
  const path = resolve(directory, `bombadil-v2-${rows}.sqlite`);
  if (!existsSync(path)) {
    mkdirSync(directory, { recursive: true });
    using temp = mkdtempDisposableSync(`${path}-`);
    const file = resolve(temp.path, "queries.sqlite");
    const cleanup = () => {
      temp.remove();
      process.exit(1);
    };
    process.once("SIGINT", cleanup);
    process.once("SIGTERM", cleanup);
    try {
      await generate(file, rows);
    } finally {
      process.off("SIGINT", cleanup);
      process.off("SIGTERM", cleanup);
    }
    try {
      linkSync(file, path);
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "EEXIST")
      ) {
        throw error;
      }
    }
  }

  using db = new DatabaseSync(path, { readOnly: true });
  const cached = db.prepare("SELECT max(rowid) AS rows FROM log_entries").get();
  if (cached?.rows !== rows) {
    throw new Error(`Unexpected fixture size in ${path}`);
  }
  return path;
}

if (import.meta.main) {
  const [, , directory, count] = process.argv;
  if (!(directory && count)) {
    throw new Error(
      "Usage: node scripts/bombadil/dataset.ts <directory> <rows>",
    );
  }
  console.log(await dataset(directory, Number(count)));
}
