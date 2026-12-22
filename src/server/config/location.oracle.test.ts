import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";

const LOCAL = "blocky-ui.yml";
const DOCKER = "/config/blocky-ui.yml";
const CUSTOM = "/custom/dns.yml";

const ENTRIES = ["absent", "file", "directory", "broken link"] as const;
type Entry = (typeof ENTRIES)[number] | "locked folder";

const disk = vi.hoisted(() => new Map<string, Entry>());
const denied = vi.hoisted(() => (path: string) => `Permission denied: ${path}`);
vi.mock("node:fs", async (load) => ({
  ...(await load<typeof import("node:fs")>()),
  existsSync: (path: string) =>
    ["file", "directory"].includes(disk.get(path) ?? "absent"),
  lstatSync: (path: string) => {
    const entry = disk.get(path) ?? "absent";
    if (entry === "locked folder") {
      throw new Error(denied(path));
    }
    return entry === "absent" ? undefined : {};
  },
}));
vi.mock("node:fs/promises", async (load) => ({
  ...(await load<typeof import("node:fs/promises")>()),
  readFile: (path: string) =>
    disk.get(path) === "file"
      ? Promise.resolve(`servers: {home: {url: "${URLS.get(path)}"}}`)
      : Promise.reject(new Error("Unreadable")),
}));

const URLS = new Map([
  [CUSTOM, "http://custom:4000"],
  [LOCAL, "http://local:4000"],
  [DOCKER, "http://docker:4000"],
]);
const LEGACY = {
  valid: { url: "http://legacy:4000", type: "" },
  invalid: { url: "not a URL", type: "not a provider" },
};

const nothing = {
  setting: undefined,
  local: "absent",
  docker: "absent",
  legacy: "valid",
} as const;

oracleProperty({
  id: "configuration-location",
  owns: ["src/env.js", "src/server/config/index.ts#getConfiguration"],
  law: {
    statement:
      "BLOCKY_UI_CONFIG selects the YAML file when it is set, and an empty value selects none. Otherwise the file in the project root is used, then the one mounted at /config. A selected path that cannot be read is an error naming that path. That includes a default path that is a broken link, or that sits in a folder Blocky UI may not open, since skipping it would also skip the admin password written there. The deprecated environment variables apply only when no file is selected, and are otherwise ignored even if invalid.",
    authority:
      "The configuration paths in blocky-ui.example.yml, and the environment-variable deprecation notice in CHANGELOG.md. Broken links and closed folders come from the admin password's security review, 2026-12-22.",
    limits:
      "An in-memory disk and one server. The Docker image's working directory is not covered.",
  },
  histories: {
    arbitrary: fc.record({
      setting: fc.constantFrom(undefined, "", CUSTOM, "/missing.yml"),
      local: fc.constantFrom(...ENTRIES),
      docker: fc.constantFrom(...ENTRIES, "locked folder"),
      legacy: fc.constantFrom("valid", "invalid"),
    }),
    fixedSeeds: [1],
    runs: 24,
    bases: 1,
    fixed: [
      { name: "project root", history: { ...nothing, local: "file" } },
      { name: "Docker mount", history: { ...nothing, docker: "file" } },
      {
        name: "project root before Docker mount",
        history: { ...nothing, local: "file", docker: "file" },
      },
      {
        name: "explicit path before both defaults",
        history: {
          ...nothing,
          setting: CUSTOM,
          local: "file",
          docker: "file",
        },
      },
      {
        name: "missing explicit path does not fall back",
        history: { ...nothing, setting: "/missing.yml", local: "file" },
      },
      {
        name: "empty setting skips the defaults",
        history: { ...nothing, setting: "", local: "file" },
      },
      {
        name: "Docker created a directory for a missing file",
        history: { ...nothing, docker: "directory" },
      },
      {
        name: "broken link in the project root",
        history: { ...nothing, local: "broken link", docker: "file" },
      },
      {
        name: "broken link at the Docker mount",
        history: { ...nothing, docker: "broken link" },
      },
      {
        name: "Docker mount in a folder that can't be opened",
        history: { ...nothing, docker: "locked folder" },
      },
      {
        name: "default file ignores invalid deprecated settings",
        history: { ...nothing, local: "file", legacy: "invalid" },
      },
      { name: "no file", history: nothing },
    ],
  },
  model: ({ setting, local, docker, legacy }) => {
    const defaults = [
      { path: LOCAL, entry: local },
      { path: DOCKER, entry: docker },
    ];
    const selected =
      setting ?? defaults.find(({ entry }) => entry !== "absent")?.path;
    if (!selected) {
      return legacy === "valid"
        ? LEGACY.valid.url
        : "Invalid environment variables";
    }
    const files = [...defaults, { path: CUSTOM, entry: "file" }];
    const found = files.find(({ path }) => path === selected)?.entry;
    if (found === "locked folder") {
      return denied(selected);
    }
    return found === "file"
      ? URLS.get(selected)
      : `Cannot read the file configured by BLOCKY_UI_CONFIG (${selected})`;
  },
  driver: async ({ setting, local, docker, legacy }, observe) => {
    disk.clear();
    disk.set(LOCAL, local);
    disk.set(DOCKER, docker);
    disk.set(CUSTOM, "file");

    vi.stubEnv("BLOCKY_UI_CONFIG", setting);
    vi.stubEnv("BLOCKY_API_URL", LEGACY[legacy].url);
    vi.stubEnv("QUERY_LOG_TYPE", LEGACY[legacy].type);
    vi.stubEnv("QUERY_LOG_CONSOLE_PROVIDER", "");
    vi.stubEnv("BLOCKY_REQUEST_HEADERS", "");
    const errors = vi.spyOn(console, "error").mockReturnValue();
    vi.resetModules();
    try {
      const { getConfiguration } = await import("~/server/config");
      const [server] = Object.values((await getConfiguration()).servers);
      observe("source", server?.url);
    } catch (error) {
      observe("source", error instanceof Error ? error.message : String(error));
    } finally {
      errors.mockRestore();
      vi.unstubAllEnvs();
    }
  },
  check: (_, trace, expected) =>
    differs("source", "configuration-location", trace[0]?.value, expected) ??
    pass,
  calibrations: [
    {
      name: "default file ignored",
      law: "configuration-location",
      history: { fixed: "Docker mount" },
      corrupt: (trace) =>
        trace.map((item) => ({ ...item, value: LEGACY.valid.url })),
    },
    {
      name: "a folder that can't be opened counts as no file",
      law: "configuration-location",
      history: { fixed: "Docker mount in a folder that can't be opened" },
      corrupt: (trace) =>
        trace.map((item) => ({ ...item, value: LEGACY.valid.url })),
    },
  ],
});
