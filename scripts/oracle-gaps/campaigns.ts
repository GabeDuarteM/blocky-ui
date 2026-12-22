import { z } from "zod";

export const campaignName = z.enum([
  "providers",
  "statistics",
  "policy",
  "auth",
]);

interface Campaign {
  tests: string;
  sources: readonly string[];
  args: readonly string[];
  globalSetup: readonly string[];
}

export const campaigns = {
  providers: {
    tests: "src/server/logs/**/*.oracle.test.{ts,tsx}",
    sources: [
      "src/server/logs/sql/base-provider.ts",
      "src/server/logs/csv/provider.ts",
      "src/server/logs/sqlite/provider.ts",
      "src/server/logs/mysql/provider.ts",
      "src/server/logs/aggregation-utils.ts",
      "src/server/logs/victorialogs/provider.ts",
      "src/server/logs/postgres/provider.ts",
      "src/server/logs/coordinator.ts",
      "src/server/logs/sources.ts",
      "src/server/logs/merge-page.ts",
      "src/server/logs/ranked-results.ts",
      "src/server/logs/csv/files.ts",
      "src/server/logs/csv/reader.ts",
      "src/server/logs/csv/page.ts",
    ],
    args: ["--contexts", "9", "--test-timeout", "300000"],
    globalSetup: ["./src/server/logs/__tests__/containers.ts"],
  },
  statistics: {
    tests: "src/lib/**/*.oracle.test.{ts,tsx}",
    sources: [
      "src/lib/aggregate-statistics.ts",
      "src/server/blocky/statistics.ts",
      "src/lib/theme.ts",
    ],
    args: [],
    globalSetup: [],
  },
  policy: {
    tests: "scripts/{*,bombadil/**/*,oracle-gaps/**/*}.oracle.test.{ts,tsx}",
    sources: ["scripts/test-policy.ts", "scripts/oracle-gaps/review.ts"],
    args: [],
    globalSetup: [],
  },
  auth: {
    tests: "{src/server/auth,src/trpc}/**/*.oracle.test.{ts,tsx}",
    sources: [
      "src/server/auth/session.ts",
      "src/trpc/redirect-on-unauthorized.ts",
      "src/server/auth/index.ts",
      "src/server/auth/login-attempts.ts",
      "src/app/login/actions.ts",
      "src/app/api/trpc/[trpc]/route.ts",
      "src/app/page.tsx",
      "src/app/layout.tsx",
    ],
    args: [],
    globalSetup: [],
  },
} as const satisfies Record<z.infer<typeof campaignName>, Campaign>;
