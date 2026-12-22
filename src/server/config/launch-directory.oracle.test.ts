import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";

const TARGETS = {
  "relative file": { types: ["sqlite", "csv", "csv-client"], target: "logs#1" },
  "relative SQLite URI": { types: ["sqlite"], target: "file:logs%231?mode=ro" },
  "absolute SQLite URI": { types: ["sqlite"], target: "file:///logs?mode=ro" },
  "connection URL": { types: ["mysql"], target: "mysql://db/logs" },
};
const cases = Object.entries(TARGETS).flatMap(([name, { types, target }]) =>
  types.map((type) => ({ name: `${name} for ${type}`, type, target })),
);
const settings = ["blocky-ui.yml", "my config.yml", "environment"] as const;

oracleProperty({
  id: "launch-directory",
  owns: ["src/env.js", "src/server/config/index.ts#getConfiguration"],
  law: {
    statement:
      "In the standalone executable, the config file, header files and local log files are found relative to the folder it was launched from. Absolute paths and connection URLs are kept.",
    authority: "The standalone executable instructions in README.md.",
    limits: "One server and one log source on the host's path format.",
  },
  histories: {
    arbitrary: fc.record({
      setting: fc.constantFrom(...settings),
      source: fc.constantFrom(...cases),
    }),
    fixedSeeds: [1],
    runs: 10,
    fixed: cases.map((source) => ({
      name: source.name,
      history: { setting: "blocky-ui.yml" as const, source },
    })),
  },
  model: ({ setting, source: { type, target } }) => ({
    token: setting === "environment" ? undefined : "secret",
    target:
      {
        "logs#1": "<launch>/logs#1",
        "file:logs%231?mode=ro": "<launch URL>/logs%231?mode=ro",
      }[target] ?? target,
    type,
  }),
  driver: async ({ setting, source: { type, target } }, observe) => {
    using launch = mkdtempDisposableSync(join(tmpdir(), "blocky launch#"));
    writeFileSync(join(launch.path, "token"), "secret");
    if (setting === "environment") {
      vi.stubEnv("QUERY_LOG_TYPE", type);
      vi.stubEnv("QUERY_LOG_TARGET", target);
    } else {
      writeFileSync(
        join(launch.path, setting),
        `servers: {default: {url: "http://dns", headers: {Authorization: file:token}}}
logSources: {default: {type: ${type}, target: !raw "${target}"}}`,
      );
    }
    vi.stubEnv(
      "BLOCKY_UI_CONFIG",
      setting === "my config.yml" ? setting : undefined,
    );
    vi.stubEnv("BLOCKY_UI_CWD", launch.path);
    vi.resetModules();
    try {
      const { getConfiguration } = await import("~/server/config");
      const { servers, logSources } = await getConfiguration();
      observe("loaded", {
        token: servers.default?.headers.Authorization,
        target: String(logSources.default?.target)
          .replace(pathToFileURL(launch.path).href, "<launch URL>")
          .replace(launch.path + sep, "<launch>/"),
        type: logSources.default?.type,
      });
    } finally {
      vi.unstubAllEnvs();
    }
  },
  check: (_, [loaded], expected) =>
    differs("loaded", "launch directory", loaded?.value, expected) ?? pass,
  calibrations: [
    {
      name: "path left relative to the unpacked server",
      law: "launch directory",
      history: { fixed: "relative file for csv" },
      corrupt: (trace) =>
        trace.map((item) => ({
          ...item,
          value: { token: "secret", target: "logs#1", type: "csv" },
        })),
    },
  ],
});
