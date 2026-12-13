import type { SQLInputValue } from "node:sqlite";
import { DatabaseSync } from "node:sqlite";
import type { Column, SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import type { TimeRange } from "~/lib/constants";
import { cachedConnection } from "~/server/logs/connection-cache";
import {
  BaseSqlLogProvider,
  containsPattern,
  nonAscii,
} from "~/server/logs/sql/base-provider";
import { logEntries } from "~/server/logs/sqlite/schema";

// SQLite folds ASCII in LIKE and NOCASE. An ASCII filter can still match
// a Unicode value, such as "k" matching the Kelvin sign (K).
function compareIgnoringCase(
  column: Column,
  text: string,
  match: "contains" | "exact",
) {
  const lower = text.toLowerCase();
  const predicate =
    match === "contains"
      ? sql`LIKE ${containsPattern(lower)} ESCAPE '!'`
      : sql`= ${lower}`;
  const unicode = sql`unicode_lower(${column}) ${predicate}`;
  if (nonAscii.test(text)) {
    return unicode;
  }

  return sql`CASE
    WHEN length(${column}) <> octet_length(${column}) THEN ${unicode}
    ELSE ${column} COLLATE NOCASE ${predicate}
  END`;
}

export class SQLiteLogProvider extends BaseSqlLogProvider {
  private readonly dbFile: DatabaseSync;
  private readonly ownsConnection: boolean;

  constructor(options: {
    filePath: string;
    connections?: Map<string, DatabaseSync>;
  }) {
    const dbFile = cachedConnection(
      options.filePath,
      options.connections,
      () => {
        const connection = new DatabaseSync(options.filePath, {
          readOnly: true,
          timeout: 5000,
        });
        // SQLite's built-in lower() only folds ASCII, so "Ä" would never match
        // "ä" here while the other providers match it.
        connection.function(
          "unicode_lower",
          { deterministic: true },
          (value) => (typeof value === "string" ? value.toLowerCase() : value),
        );
        return connection;
      },
    );

    const db = drizzle(
      (query, params: SQLInputValue[], method) => {
        if (method !== "all" && method !== "values") {
          return Promise.reject(
            new Error("SQLite log queries must return rows"),
          );
        }
        const statement = dbFile.prepare(query);
        statement.setReturnArrays(true);
        return Promise.resolve({ rows: statement.all(...params) });
      },
      { schema: { logEntries } },
    );

    super({
      columns: logEntries,
      select: (fields) => db.select(fields).from(logEntries).$dynamic(),
    });

    this.dbFile = dbFile;
    this.ownsConnection = !options.connections;
  }

  close(): Promise<void> {
    if (this.ownsConnection) {
      this.dbFile.close();
    }

    return Promise.resolve();
  }

  protected override getTextSortExpression(column: Column): SQL {
    return sql`lower(${column})`;
  }

  protected override containsIgnoringCase(column: Column, text: string): SQL {
    return compareIgnoringCase(column, text, "contains");
  }

  protected override equalsIgnoringCase(column: Column, text: string): SQL {
    return compareIgnoringCase(column, text, "exact");
  }

  protected override getBucketExpression(range: TimeRange): SQL {
    const col = logEntries.requestTs.name;

    switch (range) {
      case "1h":
        return sql.raw(
          `strftime('%Y-%m-%d %H:', ${col}) || printf('%02d', (cast(strftime('%M', ${col}) as integer) / 5) * 5)`,
        );
      case "24h":
        return sql.raw(`strftime('%Y-%m-%d %H:00', ${col})`);
      case "7d":
        return sql.raw(
          `strftime('%Y-%m-%d ', ${col}) || printf('%02d', (cast(strftime('%H', ${col}) as integer) / 6) * 6) || ':00'`,
        );
      case "30d":
        return sql.raw(`strftime('%Y-%m-%d', ${col})`);

      default:
        throw new Error(`Unexpected value: ${range satisfies never}`);
    }
  }
}
