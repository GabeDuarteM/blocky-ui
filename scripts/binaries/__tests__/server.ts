// Replaces the Next.js server in the launcher tests, which would otherwise need a
// full build. It prints what the launcher gave it, then exits with EXIT_CODE or
// sends SHUTDOWN_SIGNAL to the launcher and waits to be stopped.

import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { getConfiguration } from "~/server/config";
import type { DatabaseTarget } from "~/server/config/schema";

const { HOSTNAME, PORT, EXIT_CODE, INSTANCE_PATH, SHUTDOWN_SIGNAL } =
  process.env;

function readTarget(type: string, target: string | DatabaseTarget) {
  if (typeof target !== "string" || type === "mysql") {
    return target;
  }
  if (type !== "sqlite") {
    return readFileSync(target, "utf8");
  }
  using db = new DatabaseSync(target, { readOnly: true });
  const contents = db.prepare("SELECT value FROM marker").get()?.value;
  return target.startsWith("file:")
    ? `${contents}${new URL(target).search}`
    : contents;
}

writeFileSync(INSTANCE_PATH ?? "", realpathSync(process.cwd()));
const { servers, logSources } = await getConfiguration();
const source = logSources.default;
console.log(
  JSON.stringify({
    asset: readFileSync(".next/static/data", "hex"),
    host: HOSTNAME,
    port: PORT,
    token: servers.default?.headers.Authorization,
    logs: source && readTarget(source.type, source.target),
  }),
);

process.exitCode = Number(EXIT_CODE);
if (SHUTDOWN_SIGNAL) {
  const deadline = setTimeout(() => {
    console.log("server still running");
    process.exit(126);
  }, 3000);
  if (SHUTDOWN_SIGNAL !== "SIGKILL") {
    process.once(SHUTDOWN_SIGNAL, () => clearTimeout(deadline));
  }
  process.kill(process.ppid, SHUTDOWN_SIGNAL);
}
