import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import packageJson from "../package.json" with { type: "json" };

const here = import.meta.dirname;
const content = join(here, "content");
const site = join(here, ".site");
const download = join(here, ".release");
const release = `v${packageJson.version}`;

const releasedDocs = async () => {
  const response = await fetch(
    `https://github.com/GabeDuarteM/blocky-ui/archive/refs/tags/${release}.tar.gz`,
  );
  const isReleaseInProgress = response.status === 404;
  if (isReleaseInProgress) {
    return content;
  }
  if (!response.ok) {
    throw new Error(`Cannot download ${release}: HTTP ${response.status}`);
  }
  rmSync(download, { recursive: true, force: true });
  mkdirSync(download);
  execFileSync("tar", ["-xz", "--strip-components=1", "-C", download], {
    input: Buffer.from(await response.arrayBuffer()),
  });
  const docs = join(download, "docs", "content");
  return existsSync(docs) ? docs : undefined;
};

const released = await releasedDocs();
rmSync(site, { recursive: true, force: true });
if (released) {
  cpSync(released, site, { recursive: true, dereference: true });
  cpSync(content, join(site, "main"), { recursive: true, dereference: true });
}
rmSync(download, { recursive: true, force: true });

execFileSync("blume", ["build"], {
  cwd: here,
  env: { ...process.env, ...(released && { DOCS_RELEASE: release }) },
  stdio: "inherit",
});

const changelog = readdirSync(join(here, "dist", "changelog"), {
  withFileTypes: true,
});
if (!changelog.some((entry) => entry.isDirectory())) {
  throw new Error(
    "The changelog is empty because GitHub's API didn't answer. Set GITHUB_TOKEN to avoid its rate limit.",
  );
}
