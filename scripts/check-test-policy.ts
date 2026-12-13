import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { legacyTestEdit } from "./test-policy";

function git(...args: string[]) {
  return execFileSync("git", args, { encoding: "utf8" });
}

const testFile = /\.(?:test|test-d|spec)\.[cm]?[jt]sx?$/u;
const oracleFile = /\.oracle\.test\.tsx?$/u;
const browserFile = /^e2e\/.*\.spec\.ts$/u;

const target = process.env.TEST_POLICY_BASE || "origin/main";
const base = git("merge-base", "HEAD", target).trim();
const changes = [
  git("diff", "--name-only", "--no-renames", "-z", base),
  git("ls-files", "--others", "--exclude-standard", "-z"),
]
  .join("")
  .split("\0");
const previous = new Set(
  git("ls-tree", "-r", "--name-only", "-z", base).split("\0"),
);

for (const file of changes) {
  if (
    !testFile.test(file) ||
    oracleFile.test(file) ||
    browserFile.test(file) ||
    !existsSync(file)
  ) {
    continue;
  }
  if (!previous.has(file)) {
    console.error(
      `${file}: new tests must use *.oracle.test.ts or *.oracle.test.tsx`,
    );
    process.exitCode = 1;
    continue;
  }
  const before = git("show", `${base}:${file}`);
  const line = legacyTestEdit(file, before, readFileSync(file, "utf8"));
  if (line !== undefined) {
    console.error(
      `${file}:${line}: conventional tests may only be removed. Extend the owning oracle instead.`,
    );
    process.exitCode = 1;
  }
}
