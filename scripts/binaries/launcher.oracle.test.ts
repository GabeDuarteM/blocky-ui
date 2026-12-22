import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  watch,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { afterAll, beforeAll } from "vitest";

const build = mkdtempDisposableSync(join(tmpdir(), "blocky-build-"));
const work = join(build.path, "work");
const database = join(work, "queries#1.db");
const executable = join(
  build.path,
  process.platform === "win32" ? "ui.exe" : "ui",
);

const configYaml = `
servers:
  default:
    url: http://localhost:4000
    headers: {Authorization: file:token}
    logs: {source: default}
logSources:
  default:
    type: sqlite
    target: !raw "file:queries%231.db?mode=ro"
`;

beforeAll(() => {
  const cwd = build.path;
  mkdirSync(work);
  using db = new DatabaseSync(database);
  db.exec("CREATE TABLE marker AS SELECT 'contents of database' AS value");
  for (const file of ["token", "daily", "clients"]) {
    writeFileSync(join(work, file), `contents of ${file}`);
  }
  execFileSync("bun", [
    "build",
    "scripts/binaries/__tests__/fake-next-server.ts",
    "--target=bun",
    "--outfile",
    join(cwd, "server.js"),
  ]);
  mkdirSync(join(cwd, ".next/static"), { recursive: true });
  writeFileSync(join(cwd, ".next/static/data"), Buffer.from([0, 255, 17]));
  execFileSync(
    "tar",
    [
      "-czf",
      "app.tar.gz",
      "server.js",
      ".next",
      "-C",
      process.cwd(),
      "scripts/binaries/on-disconnect.ts",
    ],
    { cwd },
  );
  execFileSync("bun", [
    "build",
    resolve("scripts/binaries/launcher.ts"),
    "--target=bun",
    "--outfile",
    join(cwd, "launcher.js"),
  ]);
  execFileSync(
    "bun",
    [
      "build",
      "launcher.js",
      "--compile",
      "--asset=app.tar.gz",
      "--outfile",
      executable,
    ],
    { cwd },
  );
});
afterAll(() => build.remove());

const yaml = {
  token: "contents of token",
  logs: "contents of database?mode=ro",
};
const sources = {
  config: {
    ...yaml,
    file: "my config.yml",
    env: { BLOCKY_UI_CONFIG: "my config.yml" },
  },
  defaultConfig: { ...yaml, file: "blocky-ui.yml", env: {} },
  mysql: {
    env: { QUERY_LOG_TYPE: "mysql", QUERY_LOG_TARGET: "mysql://db/logs" },
    logs: "mysql://db/logs",
  },
  sqlite: {
    env: { QUERY_LOG_TYPE: "sqlite", QUERY_LOG_TARGET: "queries#1.db" },
    logs: "contents of database",
  },
  uri: {
    env: {
      QUERY_LOG_TYPE: "sqlite",
      QUERY_LOG_TARGET: `${pathToFileURL(database).href}?mode=ro`,
    },
    logs: "contents of database?mode=ro",
  },
  relativeUri: {
    env: {
      QUERY_LOG_TYPE: "sqlite",
      QUERY_LOG_TARGET: "file:queries%231.db?mode=ro",
    },
    logs: "contents of database?mode=ro",
  },
  csv: {
    env: { QUERY_LOG_TYPE: "csv", QUERY_LOG_TARGET: "daily" },
    logs: "contents of daily",
  },
  client: {
    env: { QUERY_LOG_TYPE: "csv-client", QUERY_LOG_TARGET: "clients" },
    logs: "contents of clients",
  },
};
const defaults = {
  customData: false,
  host: undefined,
  port: undefined,
  status: 0,
  source: sources.config,
  signal: "",
} as const;
const signals =
  process.platform === "win32"
    ? []
    : ["SIGINT", "SIGTERM", "SIGHUP", "SIGKILL"];

oracleProperty({
  id: "standalone-launch",
  owns: [
    "scripts/binaries/launcher.ts",
    "scripts/binaries/on-disconnect.ts",
    "src/server/config/index.ts",
  ],
  law: {
    statement:
      "The dashboard runs from user data outside the system temp folder, passes HOSTNAME and PORT to Next.js unchanged, reads relative paths from the folder it was launched in, forwards shutdown signals and removes its files even if the launcher is killed.",
    authority:
      "The BlockyUI standalone release contract and Next.js standalone server settings.",
    limits: "A local Bun executable with an embedded fixture server.",
  },
  histories: {
    arbitrary: fc.record({
      customData: fc.boolean(),
      host: fc.constantFrom(undefined, "192.168.1.162", "::1", "localhost"),
      port: fc.constantFrom(undefined, "8080", "65535"),
      status: fc.integer({ min: 0, max: 125 }),
      source: fc.constantFrom(...Object.values(sources)),
      signal: fc.constantFrom("", ...signals),
    }),
    fixedSeeds: [1],
    runs: 5,
    bases: 1,
    fixed: [
      {
        name: "custom address and port",
        history: { ...defaults, host: "192.168.1.162", port: "8080" },
      },
      {
        name: "relative config, header file and SQLite URI",
        history: defaults,
      },
      {
        name: "blocky-ui.yml in the launch folder",
        history: { ...defaults, source: sources.defaultConfig },
      },
      {
        name: "service account with a linked data directory",
        history: { ...defaults, customData: true },
      },
      {
        name: "relative CSV path",
        history: { ...defaults, source: sources.csv },
      },
      {
        name: "relative client CSV path",
        history: { ...defaults, source: sources.client },
      },
      {
        name: "absolute SQLite URI",
        history: { ...defaults, source: sources.uri },
      },
      {
        name: "relative SQLite URI",
        history: { ...defaults, source: sources.relativeUri },
      },
      {
        name: "remote database",
        history: { ...defaults, source: sources.mysql },
      },
      {
        name: "relative SQLite file",
        history: { ...defaults, source: sources.sqlite },
      },
      ...signals.map((signal) => ({
        name:
          signal === "SIGKILL"
            ? "launcher killed while the server is running"
            : `forward ${signal} to the running server`,
        history: { ...defaults, signal },
      })),
    ],
    states: ["failed", "configured"],
    constructed: [
      {
        name: "generated YAML launch",
        enters: ["configured"],
        build: (history) => ({
          ...history,
          source: sources.config,
        }),
      },
      {
        name: "server failure with a local query log",
        enters: ["failed"],
        build: (history) => ({
          ...history,
          signal: "",
          status: 1,
          source: sources.sqlite,
        }),
      },
    ],
  },
  reached: ({ status, signal, source }) => [
    ...(status && signal !== "SIGKILL" ? ["failed"] : []),
    ...("file" in source ? ["configured"] : []),
  ],
  model: ({ host, port, status, source, signal }) => [
    JSON.stringify({
      asset: "00ff11",
      host,
      port,
      token: "token" in source ? source.token : undefined,
      logs: source.logs,
    }),
    signal === "SIGKILL" ? signal : status,
    true,
    false,
  ],
  driver: ({ customData, host, port, status, source, signal }, observe) => {
    using temp = mkdtempDisposableSync(join(tmpdir(), "blocky-run-"));
    const home = join(temp.path, "home");
    const data = customData ? join(temp.path, "data") : undefined;
    const expectedRoot = process.platform === "darwin" ? home : (data ?? home);
    const instancePath = join(temp.path, "instance");
    mkdirSync(home);
    if (data) {
      const storage = join(temp.path, "storage");
      mkdirSync(storage);
      symlinkSync(storage, data, "junction");
    }
    using cleanup = new DisposableStack();
    if ("file" in source) {
      const path = join(work, source.file);
      writeFileSync(path, configYaml);
      cleanup.defer(() => rmSync(path));
    }
    const result = spawnSync(executable, [], {
      cwd: work,
      encoding: "utf8",
      timeout: 5000,
      killSignal: "SIGKILL",
      env: {
        NODE_ENV: "production",
        ...source.env,
        HOSTNAME: host,
        PORT: port,
        EXIT_CODE: String(status),
        SHUTDOWN_SIGNAL: signal,
        INSTANCE_PATH: instancePath,
        HOME: home,
        USERPROFILE: home,
        LOCALAPPDATA: data,
        XDG_DATA_HOME: data,
        TMPDIR: temp.path,
        TEMP: temp.path,
        TMP: temp.path,
      },
    });
    observe("server", result.stdout.trim());
    observe("status", result.signal ?? result.status);
    const instance = readFileSync(instancePath, "utf8");
    observe("user data", instance.startsWith(realpathSync(expectedRoot) + sep));
    observe("instance left behind", existsSync(instance));
  },
  check: (_, trace, expected) =>
    differs(
      "result",
      "standalone-launch",
      trace.map(({ value }) => value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: "custom address ignored",
      law: "standalone-launch",
      history: { fixed: "custom address and port" },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "server"
            ? {
                ...item,
                value: String(item.value).replace("192.168.1.162", "0.0.0.0"),
              }
            : item,
        ),
    },
    {
      name: "successful server reported as failure",
      law: "standalone-launch",
      history: { fixed: "relative config, header file and SQLite URI" },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "status" ? { ...item, value: 1 } : item,
        ),
    },
  ],
});

if (process.platform === "linux") {
  oracleProperty({
    id: "standalone-startup-interruption",
    owns: ["scripts/binaries/launcher.ts"],
    law: {
      statement:
        "An interrupted startup returns the signal's exit status and leaves no instance directory.",
      authority:
        "The standalone shutdown contract and Linux shell signal exit codes.",
      limits:
        "Linux file notifications during extraction of the fixture server.",
    },
    histories: {
      arbitrary: fc.constantFrom("SIGINT", "SIGTERM", "SIGHUP"),
      fixed: [{ name: "SIGTERM during extraction", history: "SIGTERM" }],
      fixedSeeds: [1],
      runs: 2,
    },
    model: (signal) => [{ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[signal], []],
    driver: async (signal, observe) => {
      using data = mkdtempDisposableSync(join(tmpdir(), "blocky-start-"));
      const root = join(data.path, "blocky-ui");
      mkdirSync(root);
      const watcher = watch(root);
      try {
        const child = spawn(executable, [], {
          cwd: work,
          env: { NODE_ENV: "production", XDG_DATA_HOME: data.path },
          timeout: 5000,
          killSignal: "SIGKILL",
        });
        watcher.once("change", () => child.kill(signal));
        await once(child, "exit");
        observe("status", child.exitCode);
        observe("instances", readdirSync(root));
      } finally {
        watcher.close();
      }
    },
    check: (_, trace, expected) =>
      differs(
        "result",
        "standalone-startup-interruption",
        trace.map(({ value }) => value),
        expected,
      ) ?? pass,
    calibrations: [
      {
        name: "abandoned server directory",
        law: "standalone-startup-interruption",
        history: { fixed: "SIGTERM during extraction" },
        corrupt: (trace) =>
          trace.map((item) =>
            item.checkpoint === "instances"
              ? { ...item, value: ["server"] }
              : item,
          ),
      },
    ],
  });
}
