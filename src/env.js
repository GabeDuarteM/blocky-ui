import { lstatSync } from "node:fs";
import { join } from "node:path";
import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

// existsSync is also false for a broken link or a folder we can't open. That
// would skip the whole file, and the dashboard would run without its password.
const configPath =
  process.env.BLOCKY_UI_CONFIG ??
  [
    join(process.env.BLOCKY_UI_CWD ?? "", "blocky-ui.yml"),
    "/config/blocky-ui.yml",
  ].find((path) => lstatSync(path, { throwIfNoEntry: false }));
const legacyEnv = configPath ? undefined : process.env;

export const env = createEnv({
  /**
   * Specify your server-side environment variables schema here. This way you can ensure the app
   * isn't built with invalid env vars.
   */
  server: {
    BLOCKY_UI_CONFIG: z.string().optional(),
    // Environment flags for app settings are deprecated. Add new settings to the YAML config selected by BLOCKY_UI_CONFIG.
    QUERY_LOG_TYPE: z
      .enum([
        "mysql",
        "postgresql",
        "timescale",
        "sqlite",
        "csv",
        "csv-client",
        "console",
      ])
      .optional(),
    QUERY_LOG_CONSOLE_PROVIDER: z.enum(["victorialogs"]).optional(),
    QUERY_LOG_TARGET: z.string().optional(),
    NODE_ENV: z.enum(["development", "test", "production"]),
    BLOCKY_API_URL: z.url().default("http://localhost:4000"),
    BLOCKY_REQUEST_HEADERS: z
      .string()
      .transform((val) => JSON.parse(val))
      .optional(),
    DEMO_MODE: z.boolean().default(false),
    INSTANCE_NAME: z.string().optional(),
  },
  /**
   * Specify your client-side environment variables schema here. This way you can ensure the app
   * isn't built with invalid env vars. To expose them to the client, prefix them with
   * `NEXT_PUBLIC_`.
   */
  client: {},

  /**
   * You can't destruct `process.env` as a regular object in the Next.js edge runtimes (e.g.
   * middlewares) or client-side so we need to destruct manually.
   */
  runtimeEnv: {
    BLOCKY_UI_CONFIG: configPath,
    QUERY_LOG_TYPE: legacyEnv?.QUERY_LOG_TYPE,
    QUERY_LOG_CONSOLE_PROVIDER: legacyEnv?.QUERY_LOG_CONSOLE_PROVIDER,
    QUERY_LOG_TARGET: legacyEnv?.QUERY_LOG_TARGET,
    NODE_ENV: process.env.NODE_ENV,
    BLOCKY_API_URL: legacyEnv?.BLOCKY_API_URL,
    BLOCKY_REQUEST_HEADERS: legacyEnv?.BLOCKY_REQUEST_HEADERS,
    DEMO_MODE: process.env.DEMO_MODE === "true",
    INSTANCE_NAME: process.env.INSTANCE_NAME,
  },

  /**
   * Run `build` or `dev` with `SKIP_ENV_VALIDATION` to skip env validation. This is especially
   * useful for Docker builds.
   */
  skipValidation: !!process.env.SKIP_ENV_VALIDATION,
  /**
   * Makes it so that empty strings are treated as undefined. `SOME_VAR: z.string()` and
   * `SOME_VAR=''` will throw an error.
   */
  emptyStringAsUndefined: true,
});
