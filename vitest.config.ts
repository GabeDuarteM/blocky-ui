import path from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

const oracleGaps = process.env.BLOCKY_ORACLE_GAPS;
const providers = oracleGaps === "providers";

export default defineConfig({
  test: {
    include: oracleGaps
      ? [
          providers
            ? "src/server/logs/**/*.oracle.test.{ts,tsx}"
            : "scripts/**/*.oracle.test.{ts,tsx}",
        ]
      : configDefaults.include,
    globalSetup: providers ? ["./src/server/logs/__tests__/containers.ts"] : [],
    exclude: [...configDefaults.exclude, "e2e/**"],
  },
  resolve: {
    alias: {
      "~": path.resolve(import.meta.dirname, "./src"),
    },
  },
});
