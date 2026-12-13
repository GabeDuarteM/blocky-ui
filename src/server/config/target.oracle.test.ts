import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { differs, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";

const DELIVERIES = ["inline", "raw", "file"] as const;
type Delivery = (typeof DELIVERIES)[number];

interface Field {
  value: string;
  delivery: Delivery;
}

const SECRETS = {
  password: "private-password",
  header: "private-token",
  option: "private-option",
  unexpected: "private-unexpected",
};

const PORT_FORMS = {
  absent: { line: "", valid: true },
  string: { line: 'port: "3306"', valid: false },
  raw: { line: "port: !raw 3306", valid: false },
};
type Port = number | keyof typeof PORT_FORMS;

const OPTIONS = {
  absent: { line: "", outcome: "valid" },
  map: { line: `options: {note: ${SECRETS.option}}`, outcome: "valid" },
  string: { line: "options: charset=latin1", outcome: "invalid" },
  array: { line: "options: [latin1]", outcome: "invalid" },
  null: { line: "options: null", outcome: "invalid" },
  "raw-map": { line: "options: !raw {ssl: false}", outcome: "yaml" },
  "raw-list": { line: "options: {ca: !raw [first, second]}", outcome: "yaml" },
  "unknown-tag": {
    line: `options: {ca: !unknown ${SECRETS.option}}`,
    outcome: "yaml",
  },
} as const;
type Options = keyof typeof OPTIONS;

const SQL_TYPES = ["mysql", "postgresql", "timescale"] as const;
const OTHER_TYPES = ["sqlite", "csv", "csv-client", "console"] as const;
type SourceType = (typeof SQL_TYPES)[number] | (typeof OTHER_TYPES)[number];

interface History {
  type: SourceType;
  host: Field;
  username: Field;
  database: Field;
  password: string | null;
  port: Port;
  options: Options;
  unexpected: boolean;
  consoleProvider: boolean;
}

const VALID_HOSTS = ["db", "10.0.0.5", "::1", "2001:db8::1", "fe80::1%eth0"];

function mostly<T>(valid: readonly T[], invalid: readonly T[]) {
  return fc.oneof(
    { weight: 4, arbitrary: fc.constantFrom(...valid) },
    { weight: 1, arbitrary: fc.constantFrom(...invalid) },
  );
}

function field(values: fc.Arbitrary<string>) {
  return fc.record({ value: values, delivery: fc.constantFrom(...DELIVERIES) });
}

function isOptions(name: string): name is Options {
  return name in OPTIONS;
}

function optionsWith(outcome: (typeof OPTIONS)[Options]["outcome"]) {
  return Object.keys(OPTIONS)
    .filter(isOptions)
    .filter((name) => OPTIONS[name].outcome === outcome);
}

const arbitrary: fc.Arbitrary<History> = fc.record({
  type: mostly<SourceType>(SQL_TYPES, OTHER_TYPES),
  host: field(mostly(VALID_HOSTS, [""])),
  username: field(mostly(["blocky"], [""])),
  database: field(mostly(["blocky"], [""])),
  password: mostly<string | null>([SECRETS.password], [null]),
  port: mostly<Port>(["absent", 1, 3306, 65_535], [0, 65_536, "string", "raw"]),
  options: mostly(optionsWith("valid"), [
    ...optionsWith("invalid"),
    ...optionsWith("yaml"),
  ]),
  unexpected: mostly([false], [true]),
  consoleProvider: mostly([false], [true]),
});

const SOURCE = "logSources.home";
const YAML_MESSAGE = "Invalid YAML in Blocky UI configuration";
const CONFIG_PREFIX = "Invalid Blocky UI configuration at: ";
const MISPLACED_PROVIDER = `${SOURCE}.consoleProvider: Only supported for console logs`;

// A wrongly typed value makes the target match neither a connection URL nor a
// target object, so the error names the target itself.
interface Fault {
  location: string;
  wrongType: boolean;
}

// `file:` values are only read once everything else passes, so before loading
// they count as the nonempty reference that was written.
function faults(history: History, loaded: boolean): Fault[] {
  const found: Fault[] = [];
  if (!isSql(history.type)) {
    found.push({ location: "target", wrongType: true });
  }
  for (const name of ["host", "username", "database"] as const) {
    const { value, delivery } = history[name];
    if (value === "" && (loaded || delivery !== "file")) {
      found.push({ location: `target.${name}`, wrongType: false });
    }
  }
  if (typeof history.port === "number") {
    if (history.port < 1 || history.port > 65_535) {
      found.push({ location: "target.port", wrongType: false });
    }
  } else if (!PORT_FORMS[history.port].valid) {
    found.push({ location: "target.port", wrongType: true });
  }
  if (history.password === null) {
    found.push({ location: "target.password", wrongType: true });
  }
  if (OPTIONS[history.options].outcome === "invalid") {
    found.push({ location: "target.options", wrongType: true });
  }
  if (history.unexpected) {
    found.push({ location: "target", wrongType: false });
  }
  return found;
}

type Expected =
  | { kind: "accepted"; target: Record<string, unknown> }
  | { kind: "yaml" }
  | { kind: "invalid"; locations: string[] };

function model(history: History): Expected {
  if (OPTIONS[history.options].outcome === "yaml") {
    return { kind: "yaml" };
  }

  return (
    rejection(faults(history, false), history.consoleProvider) ??
    rejection(faults(history, true), false) ?? {
      kind: "accepted",
      target: {
        host: history.host.value,
        username: history.username.value,
        password: history.password,
        database: history.database.value,
        ...(typeof history.port === "number" && { port: history.port }),
        ...(history.options === "map" && { options: { note: SECRETS.option } }),
      },
    }
  );
}

function rejection(
  found: Fault[],
  consoleProvider: boolean,
): Expected | undefined {
  if (found.some((fault) => fault.wrongType)) {
    return { kind: "invalid", locations: [`${SOURCE}.target`] };
  }
  if (found.length > 0 || consoleProvider) {
    return {
      kind: "invalid",
      locations: [
        ...found.map((fault) => `${SOURCE}.${fault.location}`),
        ...(consoleProvider ? [MISPLACED_PROVIDER] : []),
      ].sort(),
    };
  }
}

function quoted(value: string) {
  return JSON.stringify(value);
}

async function scalar(
  directory: string,
  name: string,
  { value, delivery }: Field,
) {
  if (delivery === "raw") {
    return `!raw ${quoted(value)}`;
  }
  if (delivery === "file") {
    const path = join(directory, name);
    await writeFile(path, `${value}\n`);
    return quoted(`file:${path}`);
  }
  return quoted(value);
}

async function configuration(directory: string, history: History) {
  const target = [
    `host: ${await scalar(directory, "host", history.host)}`,
    `username: ${await scalar(directory, "username", history.username)}`,
    `database: ${await scalar(directory, "database", history.database)}`,
    `password: ${history.password === null ? "null" : quoted(history.password)}`,
    typeof history.port === "number"
      ? `port: ${history.port}`
      : PORT_FORMS[history.port].line,
    OPTIONS[history.options].line,
    history.unexpected ? `unexpected: ${SECRETS.unexpected}` : "",
  ].filter(Boolean);

  return [
    "servers:",
    "  nas:",
    "    url: http://blocky:4000",
    `    headers: {Authorization: ${SECRETS.header}}`,
    "    logs: {source: home}",
    "logSources:",
    "  home:",
    `    type: ${history.type}`,
    ...(history.consoleProvider ? ["    consoleProvider: victorialogs"] : []),
    "    target:",
    ...target.map((line) => `      ${line}`),
    "",
  ].join("\n");
}

const STATES = [
  "IPv6 host accepted",
  "one broken field",
  "loaded value rejected",
  "raw value rejected",
  "custom message shown",
  "YAML tag rejected",
  "object target on a non-SQL source",
] as const;
type State = (typeof STATES)[number];

function reached(history: History) {
  const states = new Set<State>();
  const expected = model(history);
  if (expected.kind === "yaml") {
    states.add("YAML tag rejected");
    return states;
  }
  if (expected.kind === "accepted") {
    if (history.host.value.includes(":")) {
      states.add("IPv6 host accepted");
    }
    return states;
  }

  if (expected.locations.includes(MISPLACED_PROVIDER)) {
    states.add("custom message shown");
  }
  if (!isSql(history.type)) {
    states.add("object target on a non-SQL source");
  }
  const [only, ...others] = faults(history, true);
  if (!only || others.length > 0 || history.consoleProvider) {
    return states;
  }
  states.add("one broken field");
  const broken = (["host", "username", "database"] as const)
    .map((name) => history[name])
    .find((value) => value.value === "");
  if (broken?.delivery === "file") {
    states.add("loaded value rejected");
  }
  if (broken?.delivery === "raw" || history.port === "raw") {
    states.add("raw value rejected");
  }
  return states;
}

const VALID_HISTORY: History = {
  type: "postgresql",
  host: { value: "db", delivery: "inline" },
  username: { value: "blocky", delivery: "inline" },
  database: { value: "blocky", delivery: "inline" },
  password: SECRETS.password,
  port: "absent",
  options: "absent",
  unexpected: false,
  consoleProvider: false,
};

function isSql(type: SourceType) {
  return SQL_TYPES.some((sql) => sql === type);
}

function validLike(history: History): History {
  return {
    ...VALID_HISTORY,
    type: isSql(history.type) ? history.type : VALID_HISTORY.type,
    host: history.host.value === "" ? VALID_HISTORY.host : history.host,
  };
}

const SINGLE_FAULTS: Record<string, Partial<History>> = {
  "port 0": { port: 0 },
  "port 65536": { port: 65_536 },
  "port as a string": { port: "string" },
  "unknown key": { unexpected: true },
  "options as a string": { options: "string" },
  "options as a list": { options: "array" },
  "null options": { options: "null" },
  "null password": { password: null },
};

oracleProperty({
  id: "structured-database-targets",
  owns: [
    "src/server/config/index.ts#getConfiguration",
    "src/server/config/schema.ts#parseConfigurationYaml",
    "src/server/config/schema.ts#parseConfiguration",
  ],
  law: {
    statement:
      "Only MySQL, PostgreSQL and Timescale sources take an object target, which loads exactly when its fields have the documented shape, however each value is written, accepting any host string including IPv6. A rejected target names each bad value at its field and an unknown key at the target, plus the custom messages that apply. A wrongly typed value or a non-SQL source is reported at the target alone, hiding everything else in that source, and values read from files are only checked once everything written inline passes. No error ever contains a secret value.",
    authority:
      "The target object documented in blocky-ui.example.yml (logSources.<id>.target). IPv6 hosts: decision by Gabe Duarte (@GabeDuarteM), 2026-12-13. Locations without values in errors: decision by Gabe Duarte (@GabeDuarteM), 2026-09-15, in 9afb6d0. Which errors a wrong type hides, and the late check of file values, pin current production behavior (Zod's string-or-object union in src/server/config/schema.ts and the two validation passes in loadConfiguration), not a documented contract.",
    limits:
      "One log source and one server. File references only for host, username and database. String targets (connection URLs and file paths) are out of scope.",
  },
  histories: {
    arbitrary,
    runs: 40,
    fixedSeeds: [1],
    bases: 2,
    states: [...STATES],
    fixed: [
      {
        name: "IPv6 host rejected by the removed driver guard",
        history: {
          ...VALID_HISTORY,
          host: { value: "2001:db8::1", delivery: "inline" },
        },
        enters: ["IPv6 host accepted"],
      },
    ],
    constructed: [
      {
        name: "IPv6 host loaded from a file",
        enters: ["IPv6 host accepted"],
        build: (history) => ({
          ...validLike(history),
          host: { value: "::1", delivery: "file" },
        }),
      },
      {
        name: "empty host loaded from a file",
        enters: ["loaded value rejected"],
        build: (history) => ({
          ...validLike(history),
          host: { value: "", delivery: "file" },
        }),
      },
      {
        name: "empty username behind !raw",
        enters: ["raw value rejected"],
        build: (history) => ({
          ...validLike(history),
          username: { value: "", delivery: "raw" },
        }),
      },
      ...Object.entries(SINGLE_FAULTS).map(([name, fault]) => ({
        name,
        enters: ["one broken field"],
        build: (history: History) => ({ ...validLike(history), ...fault }),
      })),
      {
        name: "console provider on a SQL source",
        enters: ["custom message shown"],
        build: (history) => ({ ...validLike(history), consoleProvider: true }),
      },
      {
        name: "object target on a SQLite source",
        enters: ["object target on a non-SQL source"],
        build: (history) => ({ ...validLike(history), type: "sqlite" }),
      },
      {
        name: "unknown tag inside options",
        enters: ["YAML tag rejected"],
        build: (history) => ({ ...history, options: "unknown-tag" }),
      },
    ],
  },
  reached,
  model,
  driver: async (history, observe) => {
    const directory = await mkdtemp(join(tmpdir(), "blocky-target-oracle-"));
    try {
      const path = join(directory, "blocky-ui.yml");
      await writeFile(path, await configuration(directory, history));
      vi.stubEnv("BLOCKY_UI_CONFIG", path);
      vi.resetModules();
      const { getConfiguration } = await import("~/server/config");
      await getConfiguration().then(
        (config) => observe("accepted", config.logSources.home?.target),
        (error: unknown) =>
          observe(
            "rejected",
            error instanceof Error ? error.message : String(error),
          ),
      );
    } finally {
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
  },
  check: (_, trace, expected) => {
    const [outcome] = trace;
    if (expected.kind === "accepted") {
      return (
        differs("accepted", "acceptance", outcome, {
          checkpoint: "accepted",
          value: expected.target,
        }) ?? pass
      );
    }

    if (
      outcome?.checkpoint !== "rejected" ||
      typeof outcome.value !== "string"
    ) {
      return violation("accepted", "expected a rejection", "acceptance");
    }
    const message = outcome.value;

    const leaked = Object.values(SECRETS).filter((secret) =>
      message.includes(secret),
    );
    if (leaked.length > 0) {
      return violation(
        "rejected",
        `the error exposes ${leaked.join(", ")}`,
        "no secrets in errors",
      );
    }

    if (expected.kind === "yaml") {
      return (
        differs("rejected", "rejection message", message, YAML_MESSAGE) ?? pass
      );
    }
    return (
      differs(
        "rejected",
        "rejection message",
        message.startsWith(CONFIG_PREFIX)
          ? message.slice(CONFIG_PREFIX.length).split(", ").sort()
          : message,
        expected.locations,
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "the IPv6 guard comes back",
      law: "acceptance",
      history: { fixed: "IPv6 host rejected by the removed driver guard" },
      corrupt: () => [
        {
          checkpoint: "rejected",
          value: `${CONFIG_PREFIX}${SOURCE}.target.host: Due to upstream driver limitations, IPv6 addresses are not supported here.`,
        },
      ],
    },
    {
      name: "a loaded value skips validation",
      law: "acceptance",
      history: { constructed: "empty host loaded from a file" },
      corrupt: () => [{ checkpoint: "accepted", value: { host: "" } }],
    },
    {
      name: "the error blames the whole target",
      law: "rejection message",
      history: { constructed: "empty host loaded from a file" },
      corrupt: () => [
        { checkpoint: "rejected", value: `${CONFIG_PREFIX}${SOURCE}.target` },
      ],
    },
    {
      name: "the error echoes the invalid value",
      law: "rejection message",
      history: { constructed: "options as a string" },
      corrupt: () => [
        {
          checkpoint: "rejected",
          value: `${CONFIG_PREFIX}${SOURCE}.target: charset=latin1`,
        },
      ],
    },
    {
      name: "the custom message is dropped",
      law: "rejection message",
      history: { constructed: "console provider on a SQL source" },
      corrupt: () => [
        {
          checkpoint: "rejected",
          value: `${CONFIG_PREFIX}${SOURCE}.consoleProvider`,
        },
      ],
    },
    {
      name: "the error quotes the password",
      law: "no secrets in errors",
      history: { constructed: "empty username behind !raw" },
      corrupt: () => [
        {
          checkpoint: "rejected",
          value: `${CONFIG_PREFIX}${SOURCE}.target.password: ${SECRETS.password}`,
        },
      ],
    },
  ],
});
