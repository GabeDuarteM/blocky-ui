import { rm } from "node:fs/promises";
import { vi } from "vitest";
import { parseConfiguration } from "~/server/config/schema";
import { createLogCoordinator } from "~/server/logs/coordinator";
import type { LogEntry, LogProvider } from "~/server/logs/types";
import { setupCsv, setupSqlite } from "./setup";

export const SOURCE_FAILURE = "Unable to read this log source.";

export type Failure = "none" | "connect" | "query" | { afterAnswers: number };

const RUNAWAY_CALL_LIMIT = 1000;

function answersBefore(failure: Failure) {
  if (failure === "none") {
    return RUNAWAY_CALL_LIMIT;
  }
  return typeof failure === "object" ? failure.afterAnswers : 0;
}

function failing(
  provider: LogProvider,
  answers: number,
  called: (refused: boolean) => void,
) {
  let remaining = answers;
  return new Proxy(provider, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== "function" || key === "close") {
        return value;
      }
      return (...args: unknown[]) => {
        called(remaining === 0);
        if (remaining > 0) {
          remaining -= 1;
          return Reflect.apply(value, target, args);
        }
        return Promise.reject(new Error("The database is unavailable"));
      };
    },
  });
}

export async function withCoordinator(
  sources: {
    id: string;
    kind: "sqlite" | "csv";
    entries: LogEntry[];
    failure?: Failure;
  }[],
  servers: Record<string, { source: string; hostname?: string } | undefined>,
  use: (
    logs: ReturnType<typeof createLogCoordinator>,
    sources: {
      refusals: ReadonlyMap<string, number>;
      calls: ReadonlyMap<string, number>;
    },
  ) => Promise<void>,
) {
  const fixtures = sources.map(({ id, kind, entries, failure = "none" }) => {
    const {
      provider,
      directory,
    }: { provider: LogProvider; directory: string } = (
      kind === "csv" ? setupCsv : setupSqlite
    )(entries);
    return { id, provider, directory, failure };
  });
  const refusals = new Map<string, number>();
  const calls = new Map<string, number>();
  const logged = vi.spyOn(console, "error").mockReturnValue(undefined);
  try {
    const configuration = parseConfiguration({
      servers: Object.fromEntries(
        Object.entries(servers).map(([id, logs]) => [
          id,
          { url: `http://${id}`, logs },
        ]),
      ),
      logSources: Object.fromEntries(
        fixtures.map(({ id }) => [id, { type: "csv", target: id }]),
      ),
    });
    await use(
      createLogCoordinator(configuration, (source) => {
        const fixture = fixtures.find(({ id }) => id === source.target);
        if (!fixture || fixture.failure === "connect") {
          return Promise.reject(new Error("Unable to open the log source"));
        }
        return Promise.resolve(
          failing(
            fixture.provider,
            answersBefore(fixture.failure),
            (wasRefused) => {
              calls.set(fixture.id, (calls.get(fixture.id) ?? 0) + 1);
              if (wasRefused) {
                refusals.set(fixture.id, (refusals.get(fixture.id) ?? 0) + 1);
              }
            },
          ),
        );
      }),
      { refusals, calls },
    );
  } finally {
    logged.mockRestore();
    await Promise.all(
      fixtures.map(async ({ provider, directory }) => {
        await provider.close?.();
        await rm(directory, { recursive: true, force: true });
      }),
    );
  }
}
