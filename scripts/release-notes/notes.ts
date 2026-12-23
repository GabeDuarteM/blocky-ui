import { readFile } from "node:fs/promises";
import { formatGithubRelease } from "./github-release";
import { readVersion } from "./read-version";

const changelog = await readFile("CHANGELOG.md", "utf8");
console.log(formatGithubRelease(changelog, await readVersion()));
