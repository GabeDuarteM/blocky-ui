import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { legacyTestReports } from "./test-policy";

function git(...args: string[]) {
  return execFileSync("git", args, { encoding: "utf8" });
}

const testFile = /\.(?:test|test-d|spec)\.[cm]?[jt]sx?$/u;
const oracleFile = /\.oracle\.test\.tsx?$/u;
const browserFile = /^e2e\/.*\.spec\.ts$/u;

const target = process.env.TEST_POLICY_BASE || "origin/main";
const base = git("merge-base", "HEAD", target).trim();
const changes = new Set(
  [
    git("diff", "--name-only", "--no-renames", "-z", base),
    git("ls-files", "--others", "--exclude-standard", "-z"),
  ]
    .join("")
    .split("\0"),
);
const previous = new Set(
  git("ls-tree", "-r", "--name-only", "-z", base).split("\0"),
);

const files = [...changes]
  .filter(
    (file) =>
      testFile.test(file) && !oracleFile.test(file) && !browserFile.test(file),
  )
  .toSorted()
  .map((file) => ({
    file,
    before: previous.has(file) ? git("show", `${base}:${file}`) : undefined,
    after: existsSync(file) ? readFileSync(file, "utf8") : undefined,
  }));

for (const { file, line, key } of legacyTestReports(files)) {
  console.error(
    `${file}:${line}: ${JSON.stringify(key)} is a new or changed conventional test. Conventional tests may only be removed or moved unchanged. Extend the owning oracle instead.`,
  );
  process.exitCode = 1;
}
