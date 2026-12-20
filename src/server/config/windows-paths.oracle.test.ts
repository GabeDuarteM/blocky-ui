import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";

vi.mock("node:path", async (importOriginal) => {
  const { win32 } = await importOriginal<typeof import("node:path")>();
  return { ...win32, default: win32 };
});

const paths = {
  drive: { input: "C:queries.db", expected: "C:\\work\\queries.db" },
  root: { input: "\\logs\\daily", expected: "C:\\logs\\daily" },
  absolute: { input: "D:\\logs", expected: "D:\\logs" },
  share: { input: "\\\\nas\\logs\\daily", expected: "\\\\nas\\logs\\daily" },
  linked: { input: "C:link\\..\\logs", expected: "C:\\work\\link\\..\\logs" },
};

oracleProperty({
  id: "windows-launch-paths",
  owns: ["src/server/config/index.ts#launchPath"],
  law: {
    statement:
      "Local log paths use the launch directory for same-drive relative paths and its drive for rooted paths. Explicit volumes and link traversal are preserved.",
    authority:
      "Windows drive-relative and rooted path semantics and the BlockyUI standalone launch contract.",
    limits:
      "Windows path handling with a fixed launch directory and no filesystem access.",
  },
  histories: {
    arbitrary: fc.record({
      path: fc.constantFrom(...Object.values(paths)),
      type: fc.constantFrom("csv", "csv-client", "sqlite"),
    }),
    fixedSeeds: [1],
    runs: 10,
    fixed: [
      {
        name: "drive-relative SQLite file",
        history: { path: paths.drive, type: "sqlite" },
      },
      {
        name: "root-relative CSV folder",
        history: { path: paths.root, type: "csv" },
      },
      {
        name: "linked client CSV folder",
        history: { path: paths.linked, type: "csv-client" },
      },
    ],
  },
  model: ({ path }) => path.expected,
  driver: async ({ path, type }, observe) => {
    vi.stubEnv("BLOCKY_UI_CWD", "C:\\work");
    vi.stubEnv("BLOCKY_UI_CONFIG", "");
    vi.stubEnv("QUERY_LOG_TYPE", type);
    vi.stubEnv("QUERY_LOG_TARGET", path.input);
    vi.stubEnv("DEMO_MODE", "false");
    try {
      vi.resetModules();
      const { getConfiguration } = await import("~/server/config");
      observe("target", (await getConfiguration()).logSources.default?.target);
    } finally {
      vi.unstubAllEnvs();
    }
  },
  check: (_, trace, expected) =>
    differs("target", "launch path", trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "drive repeated inside the target",
      history: { fixed: "drive-relative SQLite file" },
      law: "launch path",
      corrupt: () => [
        { checkpoint: "target", value: "C:\\work\\C:queries.db" },
      ],
    },
  ],
});
