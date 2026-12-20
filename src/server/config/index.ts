import { readFile } from "node:fs/promises";
import { parse, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { env } from "~/env";
import type { Configuration, DatabaseTarget } from "~/server/config/schema";
import {
  parseConfiguration,
  parseConfigurationYaml,
} from "~/server/config/schema";

const filePrefixPattern = /^file:(?:\/\/)?/u;
const localFileAuthority = /^file:\/\/(?:localhost)?(?=\/)/iu;
const windowsAbsoluteUri = /^file:\/(?:\/|[a-z]:\/)/iu;
const trailingSlashes = /\/+$/u;
const uriSuffixPattern = /[?#].*$/u;
const trailingNewlinePattern = /\r?\n$/u;

let configuration: Promise<Configuration> | undefined;

function launchPath(
  base: string,
  path: string,
  format: "path" | "uri" = "path",
) {
  // Keep link/.. intact until the filesystem follows the link.
  const { root } = parse(path);
  const directory = resolve(base, root);
  const prefix = directory.endsWith(sep) ? directory : directory + sep;
  const rest = path.slice(root.length);
  if (format === "uri") {
    const url = pathToFileURL(prefix, { windows: sep === "\\" });
    url.pathname = url.pathname.replace(trailingSlashes, "/");
    return url.href + rest.replaceAll(sep, "/");
  }
  return prefix + rest;
}

async function readConfigurationFile(path: string, setting: string) {
  try {
    const base = process.env.BLOCKY_UI_CWD;
    return await readFile(base ? launchPath(base, path) : path, "utf8");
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
      "BLOCKY_UI_CONFIG",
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

    const [servers, logSources] = await Promise.all([
      resolveFieldFiles("servers", "headers"),
      resolveFieldFiles("logSources", "target"),
    ]);

    return parseConfiguration({ ...config, servers, logSources });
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

function sqliteTarget(base: string, target: string) {
  if (!target.startsWith("file:")) {
    return target === ":memory:" ? target : launchPath(base, target);
  }
  const local = target.replace(localFileAuthority, "file:");
  const absolute =
    sep === "\\" ? windowsAbsoluteUri.test(local) : target.startsWith("file:/");
  if (absolute || target.startsWith("file::memory:")) {
    return target;
  }
  const suffix = local.match(uriSuffixPattern)?.[0] ?? "";
  const path = local.slice("file:".length, local.length - suffix.length);
  return launchPath(base, path, "uri") + suffix;
}

async function resolveConfiguration() {
  const config = await loadConfiguration();
  const base = process.env.BLOCKY_UI_CWD;
  if (base && !config.demoMode) {
    for (const source of Object.values(config.logSources)) {
      if (source.type === "sqlite") {
        source.target = sqliteTarget(base, source.target);
      } else if (source.type === "csv" || source.type === "csv-client") {
        source.target = launchPath(base, source.target);
      }
    }
  }
  return config;
}

export function getConfiguration(): Promise<Configuration> {
  configuration ??= resolveConfiguration();
  return configuration;
}
