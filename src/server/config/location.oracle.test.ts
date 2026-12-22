import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";

const LOCAL = "blocky-ui.yml";
const DOCKER = "/config/blocky-ui.yml";
const CUSTOM = "/custom/dns.yml";

const disk = vi.hoisted(() => new Map<string, string | null>());
vi.mock("node:fs", async (load) => ({
  ...(await load<typeof import("node:fs")>()),
  existsSync: (path: string) => disk.has(path),
}));
vi.mock("node:fs/promises", async (load) => ({
  ...(await load<typeof import("node:fs/promises")>()),
  readFile: (path: string) => {
    const contents = disk.get(path);
    return typeof contents === "string"
      ? Promise.resolve(contents)
      : Promise.reject(new Error("Unreadable"));
  },
}));

const ENTRIES = ["absent", "file", "directory"] as const;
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
      "BLOCKY_UI_CONFIG selects the YAML file when it is set, and an empty value selects none. Otherwise the file in the project root is used, then the one mounted at /config. A selected path that cannot be read is an error naming that path. The deprecated environment variables apply only when no file is selected, and are otherwise ignored even if invalid.",
    authority:
      "The configuration paths in blocky-ui.example.yml, and the environment-variable deprecation notice in CHANGELOG.md.",
    limits:
      "An in-memory disk and one server. The Docker image's working directory is not covered.",
  },
  histories: {
    arbitrary: fc.record({
      setting: fc.constantFrom(undefined, "", CUSTOM, "/missing.yml"),
      local: fc.constantFrom(...ENTRIES),
      docker: fc.constantFrom(...ENTRIES),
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
        name: "default file ignores invalid deprecated settings",
        history: { ...nothing, local: "file", legacy: "invalid" },
      },
      { name: "no file", history: nothing },
    ],
  },
  model: ({ setting, local, docker, legacy }) => {
    const files = [
      { path: CUSTOM, entry: "file", url: "http://custom:4000" },
      { path: LOCAL, entry: local, url: "http://local:4000" },
      { path: DOCKER, entry: docker, url: "http://docker:4000" },
    ];
    const selected =
      setting ??
      files.find(({ path, entry }) => path !== CUSTOM && entry !== "absent")
        ?.path;
    if (!selected) {
      return legacy === "valid"
        ? LEGACY.valid.url
        : "Invalid environment variables";
    }
    const file = files.find(({ path }) => path === selected);
    return file?.entry === "file"
      ? file.url
      : `Cannot read the file configured by BLOCKY_UI_CONFIG (${selected})`;
  },
  driver: async ({ setting, local, docker, legacy }, observe) => {
    disk.clear();
    const write = (
      path: string,
      host: string,
      entry: (typeof ENTRIES)[number],
    ) => {
      if (entry !== "absent") {
        const contents = `servers: {home: {url: "http://${host}:4000"}}`;
        disk.set(path, entry === "file" ? contents : null);
      }
    };
    write(LOCAL, "local", local);
    write(DOCKER, "docker", docker);
    write(CUSTOM, "custom", "file");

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
  ],
});
