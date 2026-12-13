import path from "node:path";
import { configDefaults, defineConfig } from "vitest/config";
import { campaignName, campaigns } from "./scripts/oracle-gaps/campaigns";

const oracleGaps = process.env.BLOCKY_ORACLE_GAPS;
const campaign = oracleGaps
  ? campaigns[campaignName.parse(oracleGaps)]
  : undefined;

export default defineConfig({
  test: {
    include: campaign ? [campaign.tests] : configDefaults.include,
    globalSetup: campaign ? [...campaign.globalSetup] : [],
    exclude: [...configDefaults.exclude, "e2e/**"],
  },
  resolve: {
    alias: {
      "~": path.resolve(import.meta.dirname, "./src"),
    },
  },
});
