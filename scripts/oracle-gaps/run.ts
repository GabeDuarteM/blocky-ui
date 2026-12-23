import { execFileSync, spawnSync } from "node:child_process";
import { campaignName, campaigns } from "./campaigns";

const [name, ...args] = process.argv.slice(2);
const suite = campaignName.parse(name);
const { sources, args: campaignArgs } = campaigns[suite];

const scope = args.includes("--full")
  ? []
  : [
      "--diff-base",
      execFileSync("git", ["merge-base", "HEAD", "origin/main"], {
        encoding: "utf8",
      }).trim(),
    ];

const run = spawnSync(
  "oracle-gaps",
  [
    "--package",
    ".",
    "--pool",
    "forks",
    "--seed",
    "1",
    ...campaignArgs,
    "--source",
    sources.join(","),
    ...scope,
    ...args.filter((arg) => arg !== "--full"),
  ],
  {
    stdio: "inherit",
    env: { ...process.env, BLOCKY_ORACLE_GAPS: suite },
  },
);
if (run.error) {
  throw run.error;
}
process.exitCode = run.status ?? 1;
