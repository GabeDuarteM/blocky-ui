import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { isDnsRecordType, isResponseType } from "../../src/lib/constants.ts";
import { normalizeLogTimestamp } from "../../src/server/logs/timestamp.ts";
import { logPages } from "./log-pages.ts";
import type { Search } from "./matrix.ts";
import { combinations, filterCase, modes, searches } from "./matrix.ts";
import { depth } from "./walk-model.ts";

export function toRow(row: Record<string, unknown>) {
  return {
    domain: String(row.question_name),
    client: String(row.client_name),
    type: String(row.question_type),
    reason: String(row.response_type),
    timestamp: String(row.request_ts),
  };
}
export type Row = ReturnType<typeof toRow>;

export function displayRow(row: Row) {
  const timestamp = normalizeLogTimestamp(row.timestamp);
  if (!timestamp) {
    throw new Error(`Invalid fixture timestamp: ${row.timestamp}`);
  }
  return { ...row, timestamp };
}

const newestFirst =
  "ORDER BY request_ts DESC, question_name, client_ip, question_type, response_type, answer";

export function firstLogRows(db: DatabaseSync, term?: string) {
  db.function("unicode_lower", (value) => String(value).toLowerCase());
  return db
    .prepare(`
    SELECT request_ts, question_name, client_name, question_type, response_type
    FROM log_entries
    WHERE :term IS NULL OR instr(
      CASE WHEN length(question_name) = octet_length(question_name)
        THEN lower(question_name) ELSE unicode_lower(question_name) END,
      :term
    ) > 0
    ${newestFirst} LIMIT :limit
  `)
    .all({
      term: term?.toLowerCase() ?? null,
      limit: term === undefined ? 100 : 10,
    })
    .map(toRow);
}

function counts(db: DatabaseSync) {
  const totals = db
    .prepare(`
    SELECT response_type,question_type,count(*) AS "all",
      sum(lower(question_name) = lower(?)) AS domain,
      sum(instr(lower(question_name),lower(?))>0) AS contains,
      sum(instr(lower(client_name),lower(?))>0) AS client
    FROM log_entries NOT INDEXED GROUP BY response_type,question_type
  `)
    .all(searches.domain, searches.contains, searches.client);
  for (const { question_type, response_type } of totals) {
    if (!isDnsRecordType(String(question_type))) {
      throw new Error(`Unsupported fixture record type: ${question_type}`);
    }
    if (!isResponseType(String(response_type))) {
      throw new Error(`Unsupported fixture response type: ${response_type}`);
    }
  }
  return (mode: Search, reason: string, type: string) =>
    totals
      .filter(
        (row) =>
          (reason === "All Reasons" || row.response_type === reason) &&
          (type === "All Types" || row.question_type === type),
      )
      .reduce((sum, row) => sum + Number(row[mode]), 0);
}

function sample(count: number, exhaustive: boolean) {
  const wanted = new Set<number>();
  const rows: Record<number, Row> = {};
  for (const { start, end } of logPages(count, exhaustive)) {
    for (let i = start; i < end; i += 1) {
      wanted.add(i);
    }
  }
  for (let i = 0; i < Math.min(depth * 10, count); i += 1) {
    wanted.add(i);
  }
  let offset = 0;
  return {
    count,
    rows,
    wanted,
    visit(row: Row) {
      if (wanted.delete(offset)) {
        rows[offset] = row;
      }
      offset += 1;
    },
  };
}

function matchingSearches(row: Row) {
  const contains = searches.contains.toLowerCase();
  const domain = row.domain.toLowerCase();
  const matches: Search[] = ["all"];
  if (domain === searches.domain) {
    matches.push("domain");
  }
  if (row.client.toLowerCase().includes(searches.client)) {
    matches.push("client");
  }
  if (domain.includes(contains)) {
    matches.push("contains");
  }

  return matches;
}

function lookup<T>(
  groups: Record<string, T>,
  mode: Search,
  reason = "All Reasons",
  type = "All Types",
) {
  const key = filterCase(mode, reason, type);
  const group = groups[key];
  if (!group) {
    throw new Error(`Missing fixture group ${key}`);
  }
  return group;
}

function collect(db: DatabaseSync, exhaustive: boolean) {
  const total = counts(db);
  const groups: Record<string, ReturnType<typeof sample>> = {};
  for (const mode of modes) {
    for (const { reason, type } of combinations) {
      groups[filterCase(mode, reason, type)] = sample(
        total(mode, reason, type),
        exhaustive,
      );
    }
  }

  const pending = new Set(
    Object.values(groups).filter((group) => group.wanted.size),
  );
  const history = db.prepare(`
    SELECT request_ts, question_name, client_name, question_type, response_type
    FROM log_entries ${newestFirst}
  `);

  for (const entry of history.iterate()) {
    const row = toRow(entry);
    for (const mode of matchingSearches(row)) {
      for (const group of [
        lookup(groups, mode),
        lookup(groups, mode, row.reason),
        lookup(groups, mode, undefined, row.type),
        lookup(groups, mode, row.reason, row.type),
      ]) {
        group.visit(row);
        if (!group.wanted.size) {
          pending.delete(group);
        }
      }
    }
    if (!pending.size) {
      break;
    }
  }
  return Object.fromEntries(
    Object.entries(groups).map(([key, { count, rows }]) => [
      key,
      { count, rows },
    ]),
  );
}

const samples = z.record(
  z.string(),
  z.object({
    count: z.int().nonnegative(),
    rows: z.record(
      z.string(),
      z.object({
        domain: z.string(),
        client: z.string(),
        type: z.string(),
        reason: z.string(),
        timestamp: z.string(),
      }),
    ),
  }),
);

function load(db: DatabaseSync, exhaustive: boolean, cache: string) {
  if (existsSync(cache)) {
    return samples.parse(JSON.parse(readFileSync(cache, "utf8")));
  }
  const groups = collect(db, exhaustive);
  writeFileSync(cache, JSON.stringify(groups));
  return groups;
}

export function logSamples(
  db: DatabaseSync,
  exhaustive: boolean,
  cache: string,
) {
  const groups = load(db, exhaustive, cache);
  return (mode: Search, reason?: string, type?: string) => {
    const { count, rows } = lookup(groups, mode, reason, type);
    return {
      count,
      page(start = 0, end = Math.min(10, count)) {
        return Array.from({ length: end - start }, (_, i) => {
          const row = rows[start + i];
          if (!row) {
            throw new Error(
              `Missing expected query at offset ${start + i} of ${count}`,
            );
          }
          return row;
        });
      },
    };
  };
}
