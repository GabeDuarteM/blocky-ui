import type { Column, SQL } from "drizzle-orm";
import { desc, gte, inArray, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import { createPool } from "mysql2/promise";
import type { TimeRange } from "~/lib/constants";
import type { DatabaseTarget } from "~/server/config/schema";
import { cachedConnection } from "~/server/logs/connection-cache";
import { publicKeyRetrieval } from "~/server/logs/mysql/public-key-retrieval";
import { logEntries } from "~/server/logs/mysql/schema";
import { BaseSqlLogProvider, nonAscii } from "~/server/logs/sql/base-provider";
import type { QueryLogsOptions } from "~/server/logs/types";

const RECENT_SEARCH_ROWS = 65_536;

export class MySQLLogProvider extends BaseSqlLogProvider {
  private readonly pool: ReturnType<typeof createPool>;
  private readonly mysqlDb;
  private readonly ownsConnection: boolean;

  constructor(options: {
    target: string | DatabaseTarget;
    connections?: Map<string, ReturnType<typeof createPool>>;
  }) {
    const pool = cachedConnection(options.target, options.connections, () => {
      if (typeof options.target === "string") {
        return createPool({
          uri: options.target,
          timezone: "+00:00",
          ...publicKeyRetrieval(options.target),
        });
      }
      const { username, options: driverOptions, ...settings } = options.target;
      return createPool({
        timezone: "+00:00",
        ...publicKeyRetrieval(),
        ...structuredClone(driverOptions),
        ...settings,
        user: username,
        password1: undefined,
        uri: undefined,
      });
    });
    const db = drizzle(pool, { schema: { logEntries }, mode: "default" });

    super({
      columns: logEntries,
      select: (fields, indexHints) =>
        db.select(fields).from(logEntries, indexHints).$dynamic(),
    });

    this.pool = pool;
    this.ownsConnection = !options.connections;
    this.mysqlDb = db;
  }

  override async getQueryLogRows(options: QueryLogsOptions) {
    if (
      !options.search ||
      options.client ||
      options.responseType ||
      options.questionType
    ) {
      return super.getQueryLogRows(options);
    }

    if (options.offset + options.limit <= RECENT_SEARCH_ROWS) {
      const [boundary] = await this.mysqlDb
        .select({ timestamp: logEntries.requestTs })
        .from(logEntries)
        .orderBy(desc(logEntries.requestTs), desc(logEntries.id))
        .offset(RECENT_SEARCH_ROWS - 1)
        .limit(1);

      if (!boundary) {
        return super.getQueryLogRows(options);
      }

      if (boundary.timestamp) {
        const recent = await this.readQueryLogRows(options, [
          gte(logEntries.requestTs, boundary.timestamp),
        ]);

        if (recent.length === options.limit) {
          return recent;
        }
      }
    }

    // Sparse matches make an ordered secondary-index scan read almost every full row.
    return this.readQueryLogRows(options, [], { useIndex: ["PRIMARY"] });
  }

  protected override hostnameExpression(): SQL {
    return sql`CAST(${logEntries.hostname} AS BINARY)`;
  }

  // The default collation also ignores accents, so "a" would match "ä".
  protected override lowercaseFilterText(text: Column | string): SQL {
    return sql`CAST(CONVERT(LOWER(${text}) USING utf8mb4) AS BINARY)`;
  }

  protected override async clientFilter(client: string): Promise<SQL> {
    const column = logEntries.clientName;
    const filter = this.containsIgnoringCase(column, client);
    if (nonAscii.test(client)) {
      return filter;
    }

    // DISTINCT can return "ß" for a group containing "ss". Keep non-ASCII
    // candidates and let the exact filter check each matching row.
    const matches = await this.mysqlDb
      .selectDistinct({ name: column })
      .from(logEntries)
      .where(
        or(
          filter,
          sql`LENGTH(CONVERT(${column} USING utf8mb4)) <> CHAR_LENGTH(${column})`,
        ),
      )
      .limit(1001);

    if (matches.length > 1000) {
      return filter;
    }

    const names = matches.flatMap(({ name }) => (name === null ? [] : [name]));
    return names.length
      ? sql`${inArray(column, names)} AND ${filter}`
      : sql`false`;
  }

  protected override getClientRankingIndexHints(
    range: TimeRange,
    filter: "all" | "blocked",
  ) {
    // Long-range client grouping otherwise favors repeated row lookups through the client-name index.
    return filter === "all" && (range === "7d" || range === "30d")
      ? { useIndex: ["PRIMARY"] }
      : undefined;
  }

  async close(): Promise<void> {
    if (this.ownsConnection) {
      await this.pool.end();
    }
  }

  protected override getBucketExpression(range: TimeRange): SQL {
    const col = logEntries.requestTs.name;

    switch (range) {
      case "1h":
        // Round to 5-minute intervals
        return sql.raw(
          `CONCAT(DATE_FORMAT(${col}, '%Y-%m-%d %H:'), LPAD(FLOOR(MINUTE(${col})/5)*5, 2, '0'))`,
        );
      case "24h":
        // Round to hourly intervals
        return sql.raw(`DATE_FORMAT(${col}, '%Y-%m-%d %H:00')`);
      case "7d":
        // Round to 6-hour intervals (0, 6, 12, 18)
        return sql.raw(
          `CONCAT(DATE_FORMAT(${col}, '%Y-%m-%d '), LPAD(FLOOR(HOUR(${col})/6)*6, 2, '0'), ':00')`,
        );
      case "30d":
        // Round to daily intervals
        return sql.raw(`DATE_FORMAT(${col}, '%Y-%m-%d')`);

      default:
        throw new Error(`Unexpected value: ${range satisfies never}`);
    }
  }
}
