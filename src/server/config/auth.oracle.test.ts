import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { differs, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";

type Value =
  | { channel: "inline"; value: string }
  | { channel: "raw"; value: string }
  | { channel: "file"; value: string; url: boolean };

interface History {
  password: Value;
  secret: Value | { channel: "missing" };
  /** Puts the auth block after a `---`, in a second YAML document. */
  separated: boolean;
}

const SECRET = "c2VjcmV0IGZvciB0aGUgb3JhY2xlIG9ubHkgMTIzNA==";
const SHORT_SECRET = "0123456789abcdef0123456789abcde";
const PASSWORDS = ["hunter2", "pässwörd 🔐", "  padded  ", ""];
const RAW_PASSWORDS = ["file:/run/secrets/admin", "hunter2", ""];
const SECRETS = [SECRET, `${SHORT_SECRET}f`, SHORT_SECRET, ""];
const RAW_SECRETS = ["file:/run/secrets/blocky_ui_secret", "file:/s"];
const MIN_SECRET = 32;
const CONFIG_PREFIX = "Invalid Blocky UI configuration at: ";
const YAML_ERROR = "Invalid YAML in Blocky UI configuration";
const SHORT_SECRET_ERROR = `auth.secret: Must be at least ${MIN_SECRET} characters`;

function anyValue(values: string[], raws: string[]): fc.Arbitrary<Value> {
  return fc.oneof(
    fc.record({
      channel: fc.constant("inline"),
      value: fc.constantFrom(...values),
    }),
    fc.record({ channel: fc.constant("raw"), value: fc.constantFrom(...raws) }),
    fc.record({
      channel: fc.constant("file"),
      value: fc.constantFrom(...values),
      url: fc.boolean(),
    }),
  );
}

const arbitrary: fc.Arbitrary<History> = fc.record({
  password: anyValue(PASSWORDS, RAW_PASSWORDS),
  secret: fc.oneof(
    { weight: 4, arbitrary: anyValue(SECRETS, RAW_SECRETS) },
    fc.record({ channel: fc.constant("missing") }),
  ),
  separated: fc.oneof(
    { weight: 7, arbitrary: fc.constant(false) },
    fc.constant(true),
  ),
});

type Expected =
  | { kind: "accepted"; auth: { password: string; secret: string } }
  | { kind: "invalid"; locations: string[] }
  | { kind: "unreadable" };

// Before loading, a file reference counts as the nonempty text that was
// written, so only what is written inline can fail the first pass.
function model({ password, secret, separated }: History): Expected {
  if (separated) {
    return { kind: "unreadable" };
  }
  const written: string[] = [];
  if (password.channel !== "file" && password.value === "") {
    written.push("auth.password");
  }
  if (secret.channel === "missing") {
    written.push("auth.secret");
  }
  if (written.length > 0 || secret.channel === "missing") {
    return { kind: "invalid", locations: written.sort() };
  }

  const loaded: string[] = [];
  if (password.value === "") {
    loaded.push("auth.password");
  }
  if (secret.value.length < MIN_SECRET) {
    loaded.push(SHORT_SECRET_ERROR);
  }
  if (loaded.length > 0) {
    return { kind: "invalid", locations: loaded.sort() };
  }
  return {
    kind: "accepted",
    auth: { password: password.value, secret: secret.value },
  };
}

const STATES = [
  "password read from a file",
  "secret read from a file",
  "file:// reference read",
  "raw reference used as the password",
  "raw reference used as the secret",
  "empty password rejected",
  "missing secret rejected",
  "short secret rejected",
  "separate document rejected",
] as const;
type State = (typeof STATES)[number];

function isRawReference(value: Value | { channel: "missing" }) {
  return value.channel === "raw" && value.value.startsWith("file:");
}

function reached(history: History) {
  const states = new Set<State>();
  const expected = model(history);
  if (expected.kind === "unreadable") {
    states.add("separate document rejected");
    return states;
  }
  if (expected.kind === "invalid") {
    if (expected.locations.includes("auth.password")) {
      states.add("empty password rejected");
    }
    if (history.secret.channel === "missing") {
      states.add("missing secret rejected");
    }
    if (expected.locations.includes(SHORT_SECRET_ERROR)) {
      states.add("short secret rejected");
    }
    return states;
  }
  const { password, secret } = history;
  if (password.channel === "file") {
    states.add("password read from a file");
  }
  if (secret.channel === "file") {
    states.add("secret read from a file");
  }
  if (
    (password.channel === "file" && password.url) ||
    (secret.channel === "file" && secret.url)
  ) {
    states.add("file:// reference read");
  }
  if (isRawReference(password)) {
    states.add("raw reference used as the password");
  }
  if (isRawReference(secret)) {
    states.add("raw reference used as the secret");
  }
  return states;
}

function yamlValue(value: Value, file: string) {
  if (value.channel === "raw") {
    return `!raw ${JSON.stringify(value.value)}`;
  }
  if (value.channel === "file") {
    return JSON.stringify(`${value.url ? "file://" : "file:"}${file}`);
  }
  return JSON.stringify(value.value);
}

async function configuration(directory: string, history: History) {
  const lines = [
    "servers:",
    "  nas:",
    "    url: http://blocky.test:4000",
    ...(history.separated ? ["---"] : []),
    "auth:",
  ];
  for (const [key, value] of [
    ["password", history.password],
    ["secret", history.secret],
  ] as const) {
    if (value.channel !== "missing") {
      const file = join(directory, key);
      if (value.channel === "file") {
        // biome-ignore lint/performance/noAwaitInLoops: Two small files, written before the configuration is read.
        await writeFile(file, `${value.value}\n`);
      }
      lines.push(`  ${key}: ${yamlValue(value, file)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

const INLINE: History = {
  password: { channel: "inline", value: "hunter2" },
  secret: { channel: "inline", value: SECRET },
  separated: false,
};

oracleProperty({
  id: "admin-auth-configuration",
  owns: [
    "src/server/config/index.ts#getConfiguration",
    "src/server/config/schema.ts#parseConfigurationYaml",
    "src/server/config/schema.ts#parseConfiguration",
  ],
  law: {
    statement:
      "An auth block loads exactly when it has a nonempty password and a secret of at least 32 characters. Both values resolve file: and file:// references to the file's contents without the trailing newline, and a !raw value is taken literally even when it looks like a reference. Values written inline are checked first: an empty password names auth.password and a missing secret names auth.secret. Only once those pass are the read values checked, naming auth.password for an empty password and auth.secret with the 32-character message for a short secret, so the length rule judges the contents, never the reference. An auth block in a second YAML document rejects the whole file, since ignoring it would leave the dashboard open.",
    authority:
      "Admin password design by Gabe Duarte (@GabeDuarteM), 2026-12-20: the signing secret is user-provided and required whenever a password is set, with the 32-character minimum Homepage uses for HOMEPAGE_AUTH_SECRET. File references and !raw follow blocky-ui.example.yml. Which errors the first pass hides pins the two validation passes in loadConfiguration, as for database targets.",
    limits:
      "One server and an auth block with a password. Errors are compared as locations, ignoring their order.",
  },
  histories: {
    arbitrary,
    runs: 40,
    fixedSeeds: [1],
    bases: 2,
    states: [...STATES],
    fixed: [
      {
        name: "short secret path with long contents",
        history: {
          ...INLINE,
          secret: { channel: "file", value: SECRET, url: false },
        },
        enters: ["secret read from a file"],
      },
      {
        name: "short secret behind !raw",
        history: { ...INLINE, secret: { channel: "raw", value: "file:/s" } },
        enters: ["short secret rejected"],
      },
    ],
    constructed: [
      {
        name: "secret from a file",
        enters: ["secret read from a file"],
        build: (history) => ({
          ...INLINE,
          secret: {
            channel: "file",
            value:
              history.secret.channel === "file" ? `${SHORT_SECRET}f` : SECRET,
            url: history.password.channel === "file",
          },
        }),
      },
      {
        name: "password from a file:// reference",
        enters: ["password read from a file", "file:// reference read"],
        build: (history) => ({
          ...history,
          password: { channel: "file", value: "pässwörd 🔐", url: true },
          secret: INLINE.secret,
          separated: false,
        }),
      },
      {
        name: "raw references",
        enters: [
          "raw reference used as the password",
          "raw reference used as the secret",
        ],
        build: () => ({
          ...INLINE,
          password: { channel: "raw", value: "file:/run/secrets/admin" },
          secret: {
            channel: "raw",
            value: "file:/run/secrets/blocky_ui_secret",
          },
        }),
      },
      {
        name: "empty password file",
        enters: ["empty password rejected"],
        build: () => ({
          ...INLINE,
          password: { channel: "file", value: "", url: false },
        }),
      },
      {
        name: "empty inline password",
        enters: ["empty password rejected"],
        build: () => ({
          ...INLINE,
          password: { channel: "inline", value: "" },
        }),
      },
      {
        name: "missing secret",
        enters: ["missing secret rejected"],
        build: (history) => ({
          ...history,
          secret: { channel: "missing" },
          separated: false,
        }),
      },
      {
        name: "short secret file",
        enters: ["short secret rejected"],
        build: () => ({
          ...INLINE,
          secret: { channel: "file", value: SHORT_SECRET, url: true },
        }),
      },
      {
        name: "auth in a second document",
        enters: ["separate document rejected"],
        build: (history) => ({ ...history, separated: true }),
      },
    ],
  },
  reached,
  model,
  driver: async (history, observe) => {
    // Kept short so a file: secret reference is under 32 characters while its
    // contents are not, which shows the length rule judges the contents.
    const directory = await mkdtemp(join(tmpdir(), "bua-"));
    try {
      const path = join(directory, "blocky-ui.yml");
      await writeFile(path, await configuration(directory, history));
      vi.stubEnv("BLOCKY_UI_CONFIG", path);
      vi.resetModules();
      const { getConfiguration } = await import("~/server/config");
      await getConfiguration().then(
        (config) => observe("accepted", config.auth),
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
          value: expected.auth,
        }) ?? pass
      );
    }
    if (
      outcome?.checkpoint !== "rejected" ||
      typeof outcome.value !== "string"
    ) {
      return violation("accepted", "expected a rejection", "acceptance");
    }
    return (
      differs(
        "rejected",
        "rejection message",
        outcome.value.startsWith(CONFIG_PREFIX)
          ? outcome.value.slice(CONFIG_PREFIX.length).split(", ").sort()
          : outcome.value,
        expected.kind === "unreadable" ? YAML_ERROR : expected.locations,
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "the length rule judges the reference",
      law: "acceptance",
      history: { fixed: "short secret path with long contents" },
      corrupt: () => [
        {
          checkpoint: "rejected",
          value: `${CONFIG_PREFIX}${SHORT_SECRET_ERROR}`,
        },
      ],
    },
    {
      name: "a short secret is accepted",
      law: "acceptance",
      history: { constructed: "short secret file" },
      corrupt: () => [
        {
          checkpoint: "accepted",
          value: { password: "hunter2", secret: SHORT_SECRET },
        },
      ],
    },
    {
      name: "the file reference is used as the password",
      law: "acceptance",
      history: { constructed: "password from a file:// reference" },
      corrupt: () => [
        {
          checkpoint: "accepted",
          value: { password: "file:///tmp/bua-x/p", secret: SECRET },
        },
      ],
    },
    {
      name: "a !raw reference is read as a file",
      law: "acceptance",
      history: { constructed: "raw references" },
      corrupt: () => [
        {
          checkpoint: "rejected",
          value: "Cannot read the file configured by auth.password",
        },
      ],
    },
    {
      name: "the secret is optional",
      law: "acceptance",
      history: { constructed: "missing secret" },
      corrupt: () => [{ checkpoint: "accepted", value: { password: "x" } }],
    },
    {
      name: "a second document is ignored",
      law: "acceptance",
      history: { constructed: "auth in a second document" },
      corrupt: () => [{ checkpoint: "accepted", value: undefined }],
    },
    {
      name: "the error drops the field",
      law: "rejection message",
      history: { constructed: "empty password file" },
      corrupt: () => [
        { checkpoint: "rejected", value: `${CONFIG_PREFIX}auth` },
      ],
    },
  ],
});
