import oracles from "@tanstack/eslint-plugin-oracles";
import parser from "@typescript-eslint/parser";

const modules = "**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}";
const legacy = "**/*.{test,spec,test-d}.{js,jsx,mjs,cjs,ts,tsx,mts,cts}";

const unitRunners = ["vitest", "node:test", "bun:test"];

function restrictTests(runners) {
  return {
    "no-restricted-imports": [
      "error",
      {
        paths: runners.map((name) => ({
          name,
          importNames: ["test", "it", "bench", "default"],
          message:
            "Register behavior with oracleProperty in an oracle test. Keep Playwright tests in e2e/*.spec.ts.",
        })),
      },
    ],
  };
}

export default [
  {
    ignores: [
      ".next/**",
      ".reports/**",
      "coverage/**",
      "playwright-report/**",
      "test-results/**",
      "build/**",
      "out/**",
      "**/.oracle-gaps-*/**",
      "**/.oracle-gaps-*",
    ],
  },
  {
    files: [modules],
    languageOptions: { parser },
    settings: { oracles: { nonTestPackages: ["@tanstack/oracles"] } },
    linterOptions: { noInlineConfig: true },
  },
  { ...oracles.configs.production, files: [modules] },
  oracles.configs.recommended,
  {
    files: [modules],
    ignores: [legacy, "!**/*.oracle.test.{ts,tsx}"],
    rules: restrictTests([...unitRunners, "@playwright/test"]),
  },
  {
    files: ["e2e/**/*.spec.ts"],
    rules: restrictTests(unitRunners),
  },
];
