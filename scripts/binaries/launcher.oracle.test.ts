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

const defaults = {
  customData: false,
  host: undefined,
  port: undefined,
  status: 0,
  signal: "",
} as const;
const signals =
  process.platform === "win32"
    ? []
    : ["SIGINT", "SIGTERM", "SIGHUP", "SIGKILL"];

oracleProperty({
  id: "standalone-launch",
  owns: ["scripts/binaries/launcher.ts", "scripts/binaries/on-disconnect.ts"],
  law: {
    statement:
      "The dashboard runs from user data outside the system temp folder, passes HOSTNAME and PORT to Next.js unchanged, tells the server which folder it was launched from, forwards SIGINT and SIGTERM, and removes its files even if the launcher is killed or its terminal closes.",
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
        name: "service account with a linked data directory",
        history: { ...defaults, customData: true },
      },
      ...signals.map((signal) => ({
        name:
          signal === "SIGKILL" || signal === "SIGHUP"
            ? `launcher ended by ${signal} while the server is running`
            : `forward ${signal} to the running server`,
        history: { ...defaults, signal },
      })),
    ],
  },
  model: ({ host, port, status, signal }) => [
    JSON.stringify({
      asset: "00ff11",
      host,
      port,
      launchedFrom: realpathSync(work),
    }),
    signal === "SIGKILL" || signal === "SIGHUP" ? signal : status,
    true,
    false,
  ],
  driver: ({ customData, host, port, status, signal }, observe) => {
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
      history: { fixed: "service account with a linked data directory" },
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
      arbitrary: fc.constantFrom("SIGINT", "SIGTERM"),
      fixed: [{ name: "SIGTERM during extraction", history: "SIGTERM" }],
      fixedSeeds: [1],
      runs: 2,
    },
    model: (signal) => [{ SIGINT: 130, SIGTERM: 143 }[signal], []],
    driver: async (signal, observe) => {
      using data = mkdtempDisposableSync(join(tmpdir(), "blocky-start-"));
      const root = join(data.path, "blocky-ui");
      mkdirSync(root);
      const watcher = watch(root);
      try {
        const child = spawn(executable, [], {
          cwd: work,
          env: {
            NODE_ENV: "production",
            XDG_DATA_HOME: data.path,
            // Keeps the server running in case the signal arrives after extraction.
            SHUTDOWN_SIGNAL: "external",
            EXIT_CODE: "0",
            INSTANCE_PATH: join(data.path, "instance"),
          },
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
