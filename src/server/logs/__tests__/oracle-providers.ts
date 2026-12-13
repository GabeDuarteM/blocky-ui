import { randomInt } from "node:crypto";
import fs from "node:fs";
import type { Observation } from "@tanstack/oracles";
import { differs } from "@tanstack/oracles";
import fc from "fast-check";
import { createConnection } from "mysql2/promise";
import postgres from "postgres";
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { beforeAll, inject, vi } from "vitest";
import { MySQLLogProvider } from "~/server/logs/mysql/provider";
import { PostgreSQLLogProvider } from "~/server/logs/postgres/provider";
import type { LogEntry, LogProvider } from "~/server/logs/types";
import { VictoriaLogsProvider } from "~/server/logs/victorialogs/provider";
import { DAY, MINUTE } from "./chart-model";

import {
  seedMysql,
  seedPostgres,
  seedVictoriaLogs,
  setupCsv,
  setupCsvClient,
  setupSqlite,
} from "./setup";

export const PROVIDER_NAMES = [
  "sqlite",
  "mysql",
  "postgres",
  "csv",
  "csvClient",
  "victorialogs",
] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];

interface Fixture {
  provider: LogProvider;
  directory?: string;
}

async function openProviders() {
  const shared = inject("oracleDatabases");
  if (shared) {
    fc.configureGlobal({ endOnFailure: true });
  }
  const { targets, stop } = shared
    ? { targets: shared, stop: undefined }
    : await (await import("./containers")).startOracleDatabases();
  const mysql = new MySQLLogProvider({ target: targets.mysql });
  const pg = new PostgreSQLLogProvider({ target: targets.postgres });
  const writer = await createConnection({
    uri: targets.mysql,
    allowPublicKeyRetrieval: true,
  }).catch(async (error: unknown) => {
    await Promise.all([mysql.close(), pg.close(), stop?.()]);
    throw error;
  });
  const pgWriter = postgres(targets.postgres, { onnotice: () => undefined });

  // VictoriaLogs is append-only. A new tenant gives each history an empty log.
  const account = String(randomInt(1, 2 ** 32));
  let project = 0;
  // A reused Vitest worker can lose Node's fetch dispatcher between mutation runs.
  const previous = getGlobalDispatcher();
  const dispatcher = new Agent();
  setGlobalDispatcher(dispatcher);
  const send = globalThis.fetch;
  const scopedFetch: typeof fetch = (input, init) => {
    const request = new Request(input, init);
    if (request.url.startsWith(`${targets.victorialogs}/`)) {
      request.headers.set("AccountID", account);
      request.headers.set("ProjectID", String(project));
    }

    return send(request);
  };
  vi.stubGlobal("fetch", scopedFetch);
  const vl = new VictoriaLogsProvider({ url: targets.victorialogs });
  const fixtures = {
    sqlite: setupSqlite,
    csv: setupCsv,
    csvClient: setupCsvClient,
    mysql: async (entries) => {
      await seedMysql(writer, entries);
      // Stale cardinality can hide the DISTINCT plan that groups "ss" with "ß".
      await writer.query("ANALYZE TABLE log_entries");
      return { provider: mysql };
    },
    postgres: async (entries) => {
      await seedPostgres(pgWriter, entries);
      return { provider: pg };
    },
    victorialogs: async (entries) => {
      project += 1;
      await seedVictoriaLogs(targets.victorialogs, entries);
      return { provider: vl };
    },
  } satisfies Record<
    ProviderName,
    (entries: LogEntry[]) => Fixture | Promise<Fixture>
  >;
  return {
    fixtures,
    async close() {
      vi.unstubAllGlobals();
      if (previous) {
        setGlobalDispatcher(previous);
      }
      try {
        await Promise.all([
          mysql.close(),
          pg.close(),
          writer.end(),
          pgWriter.end(),
          dispatcher.close(),
        ]);
      } finally {
        await stop?.();
      }
    },
  };
}

let providers: Awaited<ReturnType<typeof openProviders>>;
beforeAll(async () => {
  providers = await openProviders();
  return providers.close;
}, 120_000);

interface Dataset {
  now: number;
  rows: LogEntry[];
}

export async function mysqlWithRows(rows: LogEntry[]) {
  const { provider } = await providers.fixtures.mysql(rows);
  return provider;
}

// A rejected read must not leave other reads running against the next history.
export async function finishReads<const T extends readonly unknown[]>(
  tasks: T,
) {
  try {
    return await Promise.all(tasks);
  } catch (error) {
    await Promise.allSettled(tasks);
    throw error;
  }
}

async function mapProviders<T>(
  plan: Dataset,
  read: (provider: LogProvider, name: ProviderName) => Promise<T>,
) {
  const clock = vi.spyOn(Date, "now").mockReturnValue(plan.now);
  try {
    return await finishReads(
      PROVIDER_NAMES.map(async (name) => {
        const { provider, directory }: Fixture = await providers.fixtures[name](
          plan.rows,
        );
        try {
          return await read(provider, name);
        } finally {
          if (directory) {
            await provider.close?.();
            fs.rmSync(directory, { recursive: true, force: true });
          }
        }
      }),
    );
  } finally {
    clock.mockRestore();
  }
}

type RecordValue = (checkpoint: string, value: unknown) => void;
export async function eachProvider(
  plan: Dataset,
  observe: RecordValue,
  read: (provider: LogProvider, record: RecordValue) => Promise<void>,
) {
  const results = await mapProviders(plan, async (provider, name) => {
    const records: Observation[] = [];
    const record: RecordValue = (key, value) =>
      records.push({ checkpoint: `${name}:${key}`, value });
    try {
      await read(provider, record);
    } catch (error) {
      record("error", String(error));
    }
    return records;
  });
  for (const { checkpoint, value } of results.flat()) {
    observe(checkpoint, value);
  }
}

// Keep generated rows inside VictoriaLogs retention, including clock skew.
export const BASE_NOW = Math.floor(Date.now() / DAY) * DAY - DAY;
export const BEFORE_MIDNIGHT =
  new Date(BASE_NOW).setHours(0, 0, 0, 0) - 3 * MINUTE;

type Observations = readonly Observation[];

export function noError(observations: Observations, law: string) {
  const error = observations.find((o) => o.checkpoint.endsWith(":error"));
  return error
    ? differs(
        error.checkpoint,
        law,
        error.value,
        undefined,
        "a provider threw on a valid filter",
      )
    : undefined;
}

export const observed = (observations: Observations, checkpoint: string) =>
  observations.find((o) => o.checkpoint === checkpoint)?.value;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
