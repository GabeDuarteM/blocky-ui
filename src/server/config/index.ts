import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { env } from "~/env";
import type { Configuration, DatabaseTarget } from "~/server/config/schema";
import {
  parseConfiguration,
  parseConfigurationYaml,
} from "~/server/config/schema";

const filePrefixPattern = /^file:(?:\/\/)?/u;
const trailingNewlinePattern = /\r?\n$/u;

// biome-ignore lint/style/noProcessEnv: The standalone launcher sets this because its server runs from another folder. It is not a user setting.
const launchDirectory = process.env.BLOCKY_UI_CWD;

let configuration: Promise<Configuration> | undefined;

function launchPath(path: string) {
  // Without turbopackIgnore, Next.js copies this folder's source files into the build.
  return launchDirectory
    ? resolve(/* turbopackIgnore: true */ launchDirectory, path)
    : path;
}

async function readConfigurationFile(path: string, setting: string) {
  try {
    return await readFile(launchPath(path), "utf8");
  } catch {
    // biome-ignore lint/style/useErrorCause: Source errors may expose configuration secrets.
    throw new Error(`Cannot read the file configured by ${setting}`);
  }
}

async function resolveFileValue(value: string, setting: string) {
  const prefix = value.match(filePrefixPattern);
  if (!prefix) {
    return value;
  }

  return (
    await readConfigurationFile(value.slice(prefix[0].length), setting)
  ).replace(trailingNewlinePattern, "");
}

type ConfigurationValue = NonNullable<DatabaseTarget["options"]>[string];

async function resolveFileValues(
  value: ConfigurationValue,
  path: (string | number)[],
  isRaw: ReturnType<typeof parseConfigurationYaml>["isRaw"],
): Promise<ConfigurationValue> {
  if (typeof value === "string") {
    return isRaw(path) ? value : resolveFileValue(value, path.join("."));
  }
  if (Array.isArray(value)) {
    return Promise.all(
      value.map((entry, index) =>
        resolveFileValues(entry, [...path, index], isRaw),
      ),
    );
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      await Promise.all(
        Object.entries(value).map(async ([key, entry]) => [
          key,
          await resolveFileValues(entry, [...path, key], isRaw),
        ]),
      ),
    );
  }
  return value;
}

async function loadConfiguration(): Promise<Configuration> {
  if (env.BLOCKY_UI_CONFIG) {
    const contents = await readConfigurationFile(
      env.BLOCKY_UI_CONFIG,
      `BLOCKY_UI_CONFIG (${env.BLOCKY_UI_CONFIG})`,
    );
    const { config, isRaw } = parseConfigurationYaml(contents);

    const resolveFieldFiles = async <
      Section extends "servers" | "logSources",
      Field extends keyof Configuration[Section][string] & string,
    >(
      section: Section,
      field: Field,
    ) =>
      Object.fromEntries(
        await Promise.all(
          Object.entries(config[section]).map(async ([id, entry]) => [
            id,
            {
              ...entry,
              [field]: await resolveFileValues(
                entry[field],
                [section, id, field],
                isRaw,
              ),
            },
          ]),
        ),
      );

    const [servers, logSources, auth] = await Promise.all([
      resolveFieldFiles("servers", "headers"),
      resolveFieldFiles("logSources", "target"),
      config.auth === undefined
        ? undefined
        : resolveFileValues(config.auth, ["auth"], isRaw),
    ]);

    return parseConfiguration({ ...config, servers, logSources, auth });
  }

  const configuredSource = env.QUERY_LOG_TYPE
    ? {
        type: env.QUERY_LOG_TYPE,
        target: env.QUERY_LOG_TARGET,
        consoleProvider: env.QUERY_LOG_CONSOLE_PROVIDER,
      }
    : undefined;
  const logSource = env.DEMO_MODE
    ? { type: "csv", target: "demo" }
    : configuredSource;
  return parseConfiguration({
    instanceName: env.INSTANCE_NAME,
    demoMode: env.DEMO_MODE,
    servers: {
      default: {
        name: env.INSTANCE_NAME ?? "Blocky",
        url: env.BLOCKY_API_URL,
        headers: env.BLOCKY_REQUEST_HEADERS,
        logs: logSource ? { source: "default" } : undefined,
      },
    },
    logSources: logSource ? { default: logSource } : {},
  });
}

async function resolveConfiguration() {
  const config = await loadConfiguration();
  if (launchDirectory) {
    const base = pathToFileURL(`${launchDirectory}/`);
    for (const source of Object.values(config.logSources)) {
      if (source.type === "sqlite" && source.target.startsWith("file:")) {
        source.target = new URL(source.target, base).href;
      } else if (
        source.type === "sqlite" ||
        source.type === "csv" ||
        source.type === "csv-client"
      ) {
        source.target = launchPath(source.target);
      }
    }
  }
  return config;
}

export function getConfiguration(): Promise<Configuration> {
  configuration ??= resolveConfiguration();
  return configuration;
}
