import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  realpathSync,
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
const executable = join(
  build.path,
  process.platform === "win32" ? "ui.exe" : "ui",
);

beforeAll(() => {
  const cwd = build.path;
  mkdirSync(work);
  const storage = join(cwd, "storage");
  mkdirSync(join(storage, "nested"), { recursive: true });
  symlinkSync(join(storage, "nested"), join(work, "link"), "junction");
  for (const [directory, marker] of [
    [work, "local"],
    [storage, "linked"],
  ] as const) {
    using db = new DatabaseSync(join(directory, "queries.db"));
    db.exec("CREATE TABLE marker (value TEXT)");
    db.prepare("INSERT INTO marker VALUES (?)").run(marker);
  }
  writeFileSync(join(storage, "token"), "linked token");
  for (const file of ["token", "queries#1.db", "daily", "clients"]) {
    writeFileSync(join(work, file), `contents of ${file}`);
  }
  writeFileSync(
    join(work, "my config.yml"),
    `
servers:
  default:
    url: http://localhost:4000
    headers: {Authorization: file:link/../token}
    logs: {source: default}
logSources:
  default:
    type: sqlite
    target: !raw "file:queries.db?mode=ro"
`,
  );
  execFileSync("bun", [
    "build",
    "src/server/config/index.ts",
    "--target=bun",
    "--outfile",
    join(cwd, "config.js"),
  ]);
  mkdirSync(join(cwd, ".next/static"), { recursive: true });
  writeFileSync(join(cwd, ".next/static/data"), Buffer.from([0, 255, 17]));
  writeFileSync(
    join(cwd, "server.js"),
    `const { readFileSync, realpathSync, writeFileSync } = require("node:fs");
    writeFileSync(process.env.INSTANCE_PATH, realpathSync(process.cwd()));
    const { HOSTNAME, PORT, EXIT_CODE } = process.env;
    const config = await require("./config.js").getConfiguration();
    const target = config.logSources.default.target;

    let value = target;
    if (target.startsWith("file:///")) {
      const db = new (require("node:sqlite").DatabaseSync)(target, {readOnly: true});
      value = db.prepare("SELECT value FROM marker").get().value + new URL(target).search;
      db.close();
    } else if (target !== ":memory:" && !/^(file:|mysql:)/.test(target)) {
      value = readFileSync(target, "utf8");
    }
    console.log(JSON.stringify([
      readFileSync(".next/static/data", "hex"), HOSTNAME, PORT,
      [config.servers.default.headers.Authorization, value].filter(Boolean).join(" | ")
    ]));
    process.exitCode = Number(EXIT_CODE);
    const signal = process.env.SHUTDOWN_SIGNAL;
    if (signal) {
      const deadline = setTimeout(() => {
        console.log("server still running");
        process.exit(126);
      }, 3000);
      if (signal !== "SIGKILL") {
        process.once(signal, () => clearTimeout(deadline));
      }
      process.kill(process.ppid, signal);
    }`,
  );
  execFileSync(
    "tar",
    [
      "-czf",
      "app.tar.gz",
      "server.js",
      "config.js",
      ".next",
      "-C",
      process.cwd(),
      "scripts/binaries/on-disconnect.ts",
    ],
    { cwd },
  );
  execFileSync(
    "bun",
    [
      "build",
      resolve("scripts/binaries/launcher.ts"),
      "--compile",
      "--asset=app.tar.gz",
      "--outfile",
      executable,
    ],
    { cwd },
  );
});
afterAll(() => build.remove());

const sources = {
  config: {
    env: { BLOCKY_UI_CONFIG: "my config.yml" },
    expected:
      process.platform === "win32"
        ? "contents of token | local?mode=ro"
        : "linked token | local?mode=ro",
  },
  mysql: {
    env: { QUERY_LOG_TYPE: "mysql", QUERY_LOG_TARGET: "mysql://db/logs" },
    expected: "mysql://db/logs",
  },
  sqlite: {
    env: { QUERY_LOG_TYPE: "sqlite", QUERY_LOG_TARGET: "queries#1.db" },
    expected: "contents of queries#1.db",
  },
  uri: {
    env: {
      QUERY_LOG_TYPE: "sqlite",
      QUERY_LOG_TARGET: `${pathToFileURL(join(work, "queries.db")).href}?mode=ro`,
    },
    expected: "local?mode=ro",
  },
  relativeUri: {
    env: {
      QUERY_LOG_TYPE: "sqlite",
      QUERY_LOG_TARGET: "file:queries.db?mode=ro",
    },
    expected: "local?mode=ro",
  },
  linkedUri: {
    env: {
      QUERY_LOG_TYPE: "sqlite",
      QUERY_LOG_TARGET: "file:link/../queries.db?mode=ro",
    },
    expected: process.platform === "win32" ? "local?mode=ro" : "linked?mode=ro",
  },
  bareMemory: {
    env: { QUERY_LOG_TYPE: "sqlite", QUERY_LOG_TARGET: ":memory:" },
    expected: ":memory:",
  },
  memory: {
    env: {
      QUERY_LOG_TYPE: "sqlite",
      QUERY_LOG_TARGET: "file::memory:?cache=shared",
    },
    expected: "file::memory:?cache=shared",
  },
  csv: {
    env: { QUERY_LOG_TYPE: "csv", QUERY_LOG_TARGET: "daily" },
    expected: "contents of daily",
  },
  client: {
    env: { QUERY_LOG_TYPE: "csv-client", QUERY_LOG_TARGET: "clients" },
    expected: "contents of clients",
  },
};
const defaults = {
  customData: false,
  host: "",
  port: 3000,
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
      "The dashboard runs from user data outside the system temp folder, preserves the listener and data source, forwards shutdown signals and removes its files even if the launcher is killed.",
    authority:
      "The BlockyUI standalone release contract and Next.js standalone server settings.",
    limits: "A local Bun executable with an embedded fixture server.",
  },
  histories: {
    arbitrary: fc.record({
      customData: fc.boolean(),
      host: fc.constantFrom("", "0.0.0.0", "localhost"),
      port: fc.integer({ min: 1024, max: 65_535 }),
      status: fc.integer({ min: 0, max: 125 }),
      source: fc.constantFrom(...Object.values(sources)),
      signal: fc.constantFrom("", ...signals),
    }),
    fixedSeeds: [1],
    runs: 5,
    bases: 1,
    fixed: [
      {
        name: "relative config, header file and SQLite URI",
        history: defaults,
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
        name: "SQLite URI traversing a directory link",
        history: { ...defaults, source: sources.linkedUri },
      },
      {
        name: "bare SQLite memory target",
        history: { ...defaults, source: sources.bareMemory },
      },
      {
        name: "SQLite memory URI",
        history: { ...defaults, source: sources.memory },
      },
      ...signals.map((signal) => ({
        name:
          signal === "SIGKILL"
            ? "launcher killed while the server is running"
            : `forward ${signal} to the running server`,
        history: { ...defaults, signal },
      })),
    ],
    states: ["failed"],
    constructed: [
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
  reached: ({ status, signal }) =>
    status && signal !== "SIGKILL" ? ["failed"] : [],
  model: ({ host, port, status, source, signal }) => [
    JSON.stringify([
      "00ff11",
      host || "127.0.0.1",
      String(port),
      source.expected,
    ]),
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
    const result = spawnSync(executable, [], {
      cwd: work,
      encoding: "utf8",
      timeout: 5000,
      killSignal: "SIGKILL",
      env: {
        NODE_ENV: "production",
        ...source.env,
        HOSTNAME: "ci.example.invalid",
        BLOCKY_UI_HOST: host,
        PORT: String(port),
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
