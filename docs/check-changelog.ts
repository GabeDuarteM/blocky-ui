import { readdirSync } from "node:fs";
import { join } from "node:path";

const changelog = readdirSync(join(import.meta.dirname, "dist", "changelog"), {
  withFileTypes: true,
});
if (!changelog.some((entry) => entry.isDirectory())) {
  throw new Error(
    "The changelog is empty because GitHub's API didn't answer. Set GITHUB_TOKEN to avoid its rate limit.",
  );
}
